import * as vscode from 'vscode';
import { parseConfig, isSeverity } from './core/config';
import {
  classify,
  resolveState,
  formatCodepoint,
  ResolveResult,
} from './core/classify';
import { computeReplacePlan, offsetToPosition, ReplacePlan } from './core/replace';
import { matchesAnyGlob } from './core/glob';
import {
  Config,
  ConfigError,
  ConfigWarning,
  Finding,
  ResolvedState,
  Severity,
  SettingsError,
  SettingsOverrides,
} from './core/types';

const PARTIAL_THRESHOLD = 200_000;
const SEVERITY_RANK: Record<Severity, number> = { info: 0, warning: 1, error: 2 };

interface FolderState {
  key: string;
  folder: vscode.WorkspaceFolder | undefined;
  config: Config | null;
  warnings: ConfigWarning[];
  error: string | null;
  errorShown: string | null;
  configUri: vscode.Uri | null;
  isCustom: boolean;
  watcher: vscode.Disposable | null;
}

interface DocCache {
  version: number;
  stateKey: string;
  findings: Finding[];
  partial: boolean;
}

interface Analysis {
  config: Config;
  resolved: ResolveResult;
  fileDisabled: string[];
  cache: DocCache;
}

interface FindingArg {
  uri?: string;
  recordId?: string;
  start?: number;
  end?: number;
}

type QuickPickFinding = vscode.QuickPickItem & { finding?: Finding };

export function activate(context: vscode.ExtensionContext): void {
  const controller = new Controller(context);
  context.subscriptions.push(controller);
  setTimeout(() => {
    void controller.initialize();
  }, 0);
}

export function deactivate(): Promise<void> {
  return Promise.resolve();
}

class Controller implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private readonly folders = new Map<string, FolderState>();
  private readonly cache = new Map<string, DocCache>();
  private readonly renderTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly fullTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly diagnostics: vscode.DiagnosticCollection;
  private readonly output: vscode.OutputChannel;
  private readonly statusBar: vscode.StatusBarItem;
  private readonly previewContents = new Map<string, string>();
  private readonly shownSettingsErrors = new Set<string>();
  private readonly decorationTypes: {
    underlineInfo: vscode.TextEditorDecorationType;
    underlineWarning: vscode.TextEditorDecorationType;
    underlineError: vscode.TextEditorDecorationType;
    label: vscode.TextEditorDecorationType;
    background: vscode.TextEditorDecorationType;
    overview: vscode.TextEditorDecorationType;
  };
  private configGeneration = 0;
  private initialized = false;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.diagnostics = vscode.languages.createDiagnosticCollection('symbol-wand');
    this.output = vscode.window.createOutputChannel('Symbol Wand');
    this.statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.statusBar.command = 'symbolWand.showFindings';

    this.decorationTypes = {
      underlineInfo: vscode.window.createTextEditorDecorationType({
        border: '1px dotted',
        borderColor: new vscode.ThemeColor('editorInfo.foreground'),
        borderRadius: '2px',
        overviewRulerColor: new vscode.ThemeColor('editorInfo.foreground'),
        overviewRulerLane: vscode.OverviewRulerLane.Right,
      }),
      underlineWarning: vscode.window.createTextEditorDecorationType({
        border: '1px dotted',
        borderColor: new vscode.ThemeColor('editorWarning.foreground'),
        borderRadius: '2px',
        overviewRulerColor: new vscode.ThemeColor('editorWarning.foreground'),
        overviewRulerLane: vscode.OverviewRulerLane.Right,
      }),
      underlineError: vscode.window.createTextEditorDecorationType({
        border: '1px solid',
        borderColor: new vscode.ThemeColor('editorError.foreground'),
        borderRadius: '2px',
        overviewRulerColor: new vscode.ThemeColor('editorError.foreground'),
        overviewRulerLane: vscode.OverviewRulerLane.Right,
      }),
      label: vscode.window.createTextEditorDecorationType({}),
      background: vscode.window.createTextEditorDecorationType({
        backgroundColor: new vscode.ThemeColor('editor.wordHighlightStrongBackground'),
      }),
      overview: vscode.window.createTextEditorDecorationType({
        overviewRulerColor: new vscode.ThemeColor('editorWarning.foreground'),
        overviewRulerLane: vscode.OverviewRulerLane.Right,
      }),
    };

    this.registerPreviewProvider();
    this.registerCommands();
    this.registerProviders();
    this.registerEvents();
    this.disposables.push(
      this.diagnostics,
      this.output,
      this.statusBar,
      ...Object.values(this.decorationTypes),
    );
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    await this.reloadConfigs(true);
    this.renderVisibleEditors();
  }

  dispose(): void {
    for (const timer of this.renderTimers.values()) clearTimeout(timer);
    for (const timer of this.fullTimers.values()) clearTimeout(timer);
    this.renderTimers.clear();
    this.fullTimers.clear();
    for (const state of this.folders.values()) {
      state.watcher?.dispose();
    }
    this.folders.clear();
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
  }

  private registerPreviewProvider(): void {
    this.disposables.push(
      vscode.workspace.registerTextDocumentContentProvider('symbol-wand-preview', {
        provideTextDocumentContent: (uri) => this.previewContents.get(uri.toString()) ?? '',
      }),
    );
  }

  private registerProviders(): void {
    this.disposables.push(
      vscode.languages.registerHoverProvider(
        { scheme: '*' },
        { provideHover: (document, position) => this.provideHover(document, position) },
      ),
      vscode.languages.registerCodeActionsProvider(
        { scheme: '*' },
        { provideCodeActions: (document, range, context) => this.provideCodeActions(document, range, context) },
        { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] },
      ),
    );
  }

  private registerEvents(): void {
    this.disposables.push(
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor) this.renderEditor(editor);
        else this.updateStatusBar(undefined);
      }),
      vscode.window.onDidChangeVisibleTextEditors((editors) => {
        for (const editor of editors) this.renderEditor(editor);
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document.uri.scheme === 'output') return;
        this.invalidateForDocument(event.document);
        this.scheduleRender(event.document);
      }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        this.cache.delete(document.uri.toString());
        this.diagnostics.delete(document.uri);
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('symbolWand')) {
          void this.reloadConfigs(true);
        }
      }),
      vscode.window.onDidChangeTextEditorSelection((event) => {
        this.scheduleRender(event.textEditor.document, 60);
      }),
      vscode.window.onDidChangeTextEditorVisibleRanges((event) => {
        this.scheduleRender(event.textEditor.document, 80);
      }),
    );
  }

  private registerCommands(): void {
    const register = (id: string, handler: (...args: unknown[]) => unknown): void => {
      this.disposables.push(vscode.commands.registerCommand(id, handler));
    };
    register('symbolWand.toggleInspection', () => this.toggleInspection());
    register('symbolWand.showFindings', () => this.showFindings());
    register('symbolWand.previewReplace', () => this.runReplace(true));
    register('symbolWand.replace', () => this.runReplace(false));
    register('symbolWand.allowInFile', (arg) => this.allowInFile(arg as FindingArg | undefined));
    register('symbolWand.allowInWorkspace', (arg) => this.allowInWorkspace(arg as FindingArg | undefined));
    register('symbolWand.openConfig', (arg) => this.openConfig(arg as FindingArg | undefined));
    register('symbolWand.replaceFinding', (arg) => this.replaceSingle(arg as FindingArg | undefined));
    register('symbolWand.openDocs', () => this.openDocs());
  }

  // ---------------------------------------------------------------- configuration

  private folderKey(uri: vscode.Uri | undefined): string {
    if (!uri) return '';
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    return folder ? folder.uri.toString() : '';
  }

  private folderFor(uri: vscode.Uri | undefined): FolderState | undefined {
    const key = this.folderKey(uri);
    return this.folders.get(key);
  }

  private getConfiguration(uri: vscode.Uri | undefined): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration('symbolWand', uri);
  }

  private resolveConfigUri(
    folder: vscode.WorkspaceFolder | undefined,
    configFile: string,
  ): vscode.Uri {
    if (configFile.length === 0) {
      return vscode.Uri.joinPath(this.context.extensionUri, 'config', 'symbol-wand.default.json');
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(configFile)) {
      return vscode.Uri.parse(configFile);
    }
    if (configFile.startsWith('/') || /^[A-Za-z]:[\\/]/.test(configFile)) {
      return vscode.Uri.file(configFile);
    }
    if (folder) {
      return vscode.Uri.joinPath(folder.uri, ...configFile.split(/[\\/]/).filter(Boolean));
    }
    return vscode.Uri.file(configFile);
  }

  private async reloadConfigs(showErrors: boolean): Promise<void> {
    this.configGeneration++;
    this.cache.clear();
    const folders = vscode.workspace.workspaceFolders ?? [];
    const targets: Array<vscode.WorkspaceFolder | undefined> =
      folders.length > 0 ? [...folders] : [undefined];

    const defaultUri = vscode.Uri.joinPath(
      this.context.extensionUri,
      'config',
      'symbol-wand.default.json',
    );
    let defaultRaw: unknown = null;
    let defaultError: string | null = null;
    try {
      defaultRaw = await this.readJson(defaultUri);
    } catch (error) {
      defaultError = error instanceof Error ? error.message : String(error);
    }

    for (const folder of targets) {
      const key = folder ? folder.uri.toString() : '';
      const resource = folder?.uri;
      const cfg = this.getConfiguration(resource);
      const configFile = cfg.get<string>('configFile', '');
      const isCustom = configFile.length > 0;
      const configUri = this.resolveConfigUri(folder, configFile);

      let state = this.folders.get(key);
      if (!state) {
        state = {
          key,
          folder,
          config: null,
          warnings: [],
          error: null,
          errorShown: null,
          configUri,
          isCustom,
          watcher: null,
        };
        this.folders.set(key, state);
      }
      state.folder = folder;
      state.configUri = configUri;
      state.isCustom = isCustom;

      state.watcher?.dispose();
      state.watcher = null;
      if (isCustom) {
        const pattern = this.createWatcherPattern(configUri, folder);
        if (pattern) {
          const watcher = vscode.workspace.createFileSystemWatcher(pattern);
          const reload = (): void => {
            void this.reloadConfigs(true);
          };
          watcher.onDidChange(reload, null, this.disposables);
          watcher.onDidCreate(reload, null, this.disposables);
          watcher.onDidDelete(reload, null, this.disposables);
          state.watcher = watcher;
        }
      }

      let raw: unknown = null;
      let loadError: string | null = null;
      if (isCustom) {
        try {
          raw = await this.readJson(configUri);
        } catch (error) {
          loadError = error instanceof Error ? error.message : String(error);
        }
      } else if (defaultError !== null) {
        loadError = defaultError;
      } else {
        raw = defaultRaw;
      }

      if (loadError !== null) {
        const message = vscode.l10n.t('Failed to read configuration: {0}', loadError);
        state.error = message;
        if (!state.config) {
          state.config = null;
        }
        if (showErrors && state.errorShown !== message) {
          state.errorShown = message;
          void vscode.window.showErrorMessage(
            vscode.l10n.t('Symbol Wand: {0}', message),
          );
        }
        continue;
      }

      const parsed = parseConfig(raw);
      if (!parsed.ok) {
        const details = parsed.errors.map((err) => this.formatConfigError(err)).join('; ');
        const message = vscode.l10n.t('Configuration rejected: {0}', details);
        state.error = message;
        if (!state.config) {
          state.config = null;
        }
        if (showErrors && state.errorShown !== message) {
          state.errorShown = message;
          void vscode.window.showErrorMessage(vscode.l10n.t('Symbol Wand: {0}', message));
        }
        continue;
      }

      state.config = parsed.config;
      state.warnings = parsed.warnings;
      state.error = null;
      state.errorShown = null;
      for (const warning of parsed.warnings) {
        this.output.appendLine(
          vscode.l10n.t('Configuration warning: {0}', this.formatConfigWarning(warning)),
        );
      }
    }

    for (const [key] of this.folders) {
      if (!targets.some((folder) => (folder ? folder.uri.toString() : '') === key)) {
        this.folders.get(key)?.watcher?.dispose();
        this.folders.delete(key);
      }
    }

    this.renderVisibleEditors();
  }

  private createWatcherPattern(
    configUri: vscode.Uri,
    folder: vscode.WorkspaceFolder | undefined,
  ): vscode.GlobPattern | null {
    if (folder && configUri.scheme === folder.uri.scheme) {
      const prefix = folder.uri.path.endsWith('/') ? folder.uri.path : `${folder.uri.path}/`;
      if (configUri.path.startsWith(prefix)) {
        const relative = configUri.path.slice(prefix.length);
        return new vscode.RelativePattern(folder.uri, relative);
      }
    }
    const path = configUri.path;
    const index = path.lastIndexOf('/');
    const directory = index > 0 ? path.slice(0, index) : '/';
    const base = index >= 0 ? path.slice(index + 1) : path;
    const dirUri = configUri.with({ path: directory, query: '', fragment: '' });
    return new vscode.RelativePattern(dirUri, base);
  }

  private async readJson(uri: vscode.Uri): Promise<unknown> {
    const bytes = await vscode.workspace.fs.readFile(uri);
    const text = new TextDecoder('utf-8').decode(bytes);
    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : String(error));
    }
  }

  private formatConfigError(error: ConfigError): string {
    const id = error.id ?? '';
    const profile = error.profile ?? '';
    switch (error.code) {
      case 'invalidRoot':
        return vscode.l10n.t('root is not an object');
      case 'unsupportedSchemaVersion':
        return vscode.l10n.t('unsupported schemaVersion: {0}', error.detail ?? '');
      case 'invalidSets':
        return vscode.l10n.t('sets must contain three sections');
      case 'duplicateId':
        return vscode.l10n.t('duplicate identifier: {0}', id);
      case 'unknownDefaultProfile':
        return vscode.l10n.t('unknown defaultProfile: {0}', profile);
      case 'missingDefaultProfile':
        return vscode.l10n.t('defaultProfile is missing');
      case 'invalidProfile':
        return vscode.l10n.t('invalid profile: {0}', profile);
      case 'invalidRecord':
        return vscode.l10n.t('invalid record: {0}', id);
      case 'missingField':
        return vscode.l10n.t('record {0}: missing field {1}', id || profile, error.detail ?? '');
      case 'invalidField':
        return vscode.l10n.t('invalid field {1} in {0}', id || profile, error.detail ?? '');
      case 'missingSource':
        return vscode.l10n.t('record {0}: codepoints, ranges or sequence required', id);
      case 'multipleSources':
        return vscode.l10n.t('record {0}: only one of codepoints, ranges, sequence is allowed', id);
      case 'invalidCodepoint':
        return vscode.l10n.t('record {0}: invalid Unicode scalar value', id);
      case 'invalidRange':
        return vscode.l10n.t('record {0}: invalid range', id);
      case 'emptySequence':
        return vscode.l10n.t('record {0}: empty sequence', id);
      case 'sequenceOutsideIncorrect':
        return vscode.l10n.t('record {0}: sequence is allowed only in incorrect', id);
      case 'emptyReplaceWith':
        return vscode.l10n.t('record {0}: replaceWith must not be empty', id);
      case 'missingReplaceWith':
        return vscode.l10n.t('record {0}: replaceWith is required', id);
      case 'unknownProfileReference':
        return vscode.l10n.t('profile {0}: unknown record {1}', profile, id);
      case 'allowedNonPrintableOutside':
        return vscode.l10n.t('profile {0}: allowedNonPrintable record {1} is not nonPrintable', profile, id);
      case 'unknownSeverityOverride':
        return vscode.l10n.t('profile {0}: unknown severityOverrides record {1}', profile, id);
      default:
        return error.code;
    }
  }

  private formatConfigWarning(warning: ConfigWarning): string {
    switch (warning.code) {
      case 'recordNotInProfile':
        return vscode.l10n.t('record {0} is not included in any profile', warning.id);
      case 'replaceWithIncorrect':
        return vscode.l10n.t('profile {0}: replaceWith of {1} contains an incorrect symbol', warning.profile, warning.id);
      case 'unknownWhenKind':
        return vscode.l10n.t('record {0}: unknown when.kind, record ignored', warning.id);
      case 'emptyMixedScript':
        return vscode.l10n.t('record {0}: empty when.scripts, record ignored', warning.id);
    }
  }

  private formatSettingsError(error: SettingsError): string {
    switch (error.code) {
      case 'unknownProfile':
        return vscode.l10n.t('unknown profile in settings: {0}', error.value);
      case 'unknownRecord':
        return vscode.l10n.t('unknown record in settings: {0}', error.value);
      case 'invalidSeverity':
        return vscode.l10n.t('invalid severity in settings: {0}', error.value);
    }
  }

  // ---------------------------------------------------------------- state

  private getSettings(uri: vscode.Uri): SettingsOverrides {
    const cfg = this.getConfiguration(uri);
    const profile = cfg.get<string>('profile', 'default');
    const recordsEnabled = cfg.get<string[]>('records.enabled', []);
    const recordsDisabled = cfg.get<string[]>('records.disabled', []);
    const rawSeverity = cfg.get<Record<string, string>>('severityOverrides', {});
    const severityOverrides: Record<string, Severity> = {};
    for (const [id, value] of Object.entries(rawSeverity)) {
      if (isSeverity(value)) severityOverrides[id] = value;
    }
    return {
      profile,
      recordsEnabled,
      recordsDisabled,
      severityOverrides,
    };
  }

  private fileDisabledKey(uri: vscode.Uri): string {
    return `symbolWand.allowed.${uri.toString()}`;
  }

  private getFileDisabled(uri: vscode.Uri): string[] {
    return this.context.workspaceState.get<string[]>(this.fileDisabledKey(uri), []);
  }

  private getResolved(uri: vscode.Uri): {
    config: Config;
    resolved: ResolveResult;
    fileDisabled: string[];
  } | null {
    const folderState = this.folderFor(uri);
    if (!folderState || !folderState.config) return null;
    const config = folderState.config;
    const settings = this.getSettings(uri);
    const fileDisabled = this.getFileDisabled(uri);
    const resolved = resolveState(config, settings, fileDisabled);
    for (const error of resolved.errors) {
      const key = this.folderKey(uri) + '|' + this.formatSettingsError(error);
      if (!this.shownSettingsErrors.has(key)) {
        this.shownSettingsErrors.add(key);
        this.output.appendLine(this.formatSettingsError(error));
        void vscode.window.showWarningMessage(
          vscode.l10n.t('Symbol Wand: {0}', this.formatSettingsError(error)),
        );
      }
    }
    return { config, resolved, fileDisabled };
  }

  private stateKey(resolved: ResolvedState, fileDisabled: string[], generation: number): string {
    const overrides = Object.entries(resolved.severityOverrides)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, sev]) => `${id}:${sev}`)
      .join(',');
    return [
      generation,
      resolved.profileId,
      resolved.activeCorrect.map((r) => r.id).join(','),
      resolved.activeIncorrect.map((r) => r.id).join(','),
      resolved.activeNonPrintable.map((r) => r.id).join(','),
      [...resolved.allowedNonPrintableIds].join(','),
      overrides,
      fileDisabled.join(','),
    ].join('|');
  }

  private isExcluded(document: vscode.TextDocument): boolean {
    const cfg = this.getConfiguration(document.uri);
    const globs = cfg.get<string[]>('files.exclude', []);
    const relative = vscode.workspace.asRelativePath(document.uri, false);
    return matchesAnyGlob(relative, globs) || matchesAnyGlob(document.uri.path, globs);
  }

  private exceedsSizeLimit(document: vscode.TextDocument): boolean {
    const cfg = this.getConfiguration(document.uri);
    const maxKb = cfg.get<number>('files.maxSizeKb', 2048);
    return document.getText().length > maxKb * 1024;
  }

  private inspectionEffective(document: vscode.TextDocument): boolean {
    const cfg = this.getConfiguration(document.uri);
    const globalEnabled = cfg.get<boolean>('enabled', true);
    const override = this.context.workspaceState.get<boolean>(
      `symbolWand.inspect.${document.uri.toString()}`,
    );
    return override !== undefined ? override : globalEnabled;
  }

  private getAnalysis(document: vscode.TextDocument, editor?: vscode.TextEditor): Analysis | null {
    const resolvedInfo = this.getResolved(document.uri);
    if (!resolvedInfo) return null;
    if (this.exceedsSizeLimit(document)) return null;

    const { config, resolved, fileDisabled } = resolvedInfo;
    const key = this.stateKey(resolved.state, fileDisabled, this.configGeneration);
    const uriKey = document.uri.toString();
    const cached = this.cache.get(uriKey);
    if (cached && cached.version === document.version && cached.stateKey === key) {
      if (cached.partial) this.scheduleFullAnalysis(document);
      return { config, resolved, fileDisabled, cache: cached };
    }

    const text = document.getText();
    const cfg = this.getConfiguration(document.uri);
    const scanVisibleOnly = cfg.get<boolean>('files.scanVisibleOnly', true);

    if (scanVisibleOnly && text.length > PARTIAL_THRESHOLD) {
      const targetEditor =
        editor ??
        vscode.window.visibleTextEditors.find(
          (item) => item.document.uri.toString() === uriKey,
        );
      const ranges = targetEditor?.visibleRanges ?? [];
      if (ranges.length > 0) {
        const findings: Finding[] = [];
        for (const range of ranges) {
          const start = document.offsetAt(range.start);
          const end = document.offsetAt(range.end);
          const slice = text.slice(start, end);
          const found = classify(slice, config, resolved.state, {
            fileStartOffset: start,
          });
          for (const finding of found) {
            findings.push({
              ...finding,
              start: finding.start + start,
              end: finding.end + start,
            });
          }
        }
        const entry: DocCache = {
          version: document.version,
          stateKey: key,
          findings: dedupeFindings(findings),
          partial: true,
        };
        this.cache.set(uriKey, entry);
        this.scheduleFullAnalysis(document);
        return { config, resolved, fileDisabled, cache: entry };
      }
    }

    const findings = classify(text, config, resolved.state);
    const entry: DocCache = {
      version: document.version,
      stateKey: key,
      findings,
      partial: false,
    };
    this.cache.set(uriKey, entry);
    return { config, resolved, fileDisabled, cache: entry };
  }

  private scheduleFullAnalysis(document: vscode.TextDocument): void {
    const uriKey = document.uri.toString();
    if (this.fullTimers.has(uriKey)) return;
    const timer = setTimeout(() => {
      this.fullTimers.delete(uriKey);
      const resolvedInfo = this.getResolved(document.uri);
      if (!resolvedInfo) return;
      if (this.exceedsSizeLimit(document)) return;
      const { config, resolved, fileDisabled } = resolvedInfo;
      const key = this.stateKey(resolved.state, fileDisabled, this.configGeneration);
      const text = document.getText();
      const findings = classify(text, config, resolved.state);
      this.cache.set(uriKey, {
        version: document.version,
        stateKey: key,
        findings,
        partial: false,
      });
      for (const editor of vscode.window.visibleTextEditors) {
        if (editor.document.uri.toString() === uriKey) {
          this.renderEditor(editor);
        }
      }
    }, 150);
    this.fullTimers.set(uriKey, timer);
  }

  // ---------------------------------------------------------------- rendering

  private invalidateForDocument(document: vscode.TextDocument): void {
    const uriKey = document.uri.toString();
    this.cache.delete(uriKey);
  }

  private scheduleRender(document: vscode.TextDocument, delay?: number): void {
    const uriKey = document.uri.toString();
    const existing = this.renderTimers.get(uriKey);
    if (existing !== undefined) clearTimeout(existing);
    const cfg = this.getConfiguration(document.uri);
    const wait = delay ?? cfg.get<number>('diagnostics.delayMs', 300);
    const timer = setTimeout(() => {
      this.renderTimers.delete(uriKey);
      const editor = vscode.window.visibleTextEditors.find(
        (item) => item.document.uri.toString() === uriKey,
      );
      if (editor) this.renderEditor(editor);
      else this.publishDiagnostics(document, []);
      if (vscode.window.activeTextEditor?.document.uri.toString() === uriKey) {
        this.updateStatusBar(editor);
      }
    }, Math.max(0, wait));
    this.renderTimers.set(uriKey, timer);
  }

  private renderVisibleEditors(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      this.renderEditor(editor);
    }
    this.updateStatusBar(vscode.window.activeTextEditor);
  }

  private renderEditor(editor: vscode.TextEditor, refreshDiagnostics = true): void {
    const document = editor.document;
    const allTypes = this.decorationTypes;
    const clearAll = (): void => {
      for (const type of Object.values(allTypes)) {
        editor.setDecorations(type, []);
      }
    };

    if (!this.inspectionEffective(document)) {
      clearAll();
      if (refreshDiagnostics) this.publishDiagnostics(document, []);
      if (vscode.window.activeTextEditor === editor) this.updateStatusBar(editor, 'off');
      return;
    }
    if (this.isExcluded(document) || this.exceedsSizeLimit(document)) {
      clearAll();
      if (refreshDiagnostics) this.publishDiagnostics(document, []);
      if (vscode.window.activeTextEditor === editor) {
        this.updateStatusBar(editor, 'off');
      }
      return;
    }

    const analysis = this.getAnalysis(document, editor);
    const folderState = this.folderFor(document.uri);
    if (!analysis || !folderState) {
      clearAll();
      if (refreshDiagnostics) this.publishDiagnostics(document, []);
      if (vscode.window.activeTextEditor === editor) this.updateStatusBar(editor, 'error');
      return;
    }

    const cfg = this.getConfiguration(document.uri);
    const mode = cfg.get<string>('display.mode', 'both');
    const ghostLabels = cfg.get<boolean>('display.ghostLabels', true);
    const background = cfg.get<boolean>('display.background', false);
    const showMinimap = cfg.get<boolean>('display.minimap', false);
    const maxDecorations = Math.max(1, cfg.get<number>('display.maxDecorations', 2000));
    const findings = analysis.cache.findings;
    const capped = findings.slice(0, maxDecorations);

    const underlineInfo: vscode.DecorationOptions[] = [];
    const underlineWarning: vscode.DecorationOptions[] = [];
    const underlineError: vscode.DecorationOptions[] = [];
    const labels: vscode.DecorationOptions[] = [];
    const backgrounds: vscode.DecorationOptions[] = [];
    const overviews: vscode.DecorationOptions[] = [];

    const cursorLines = new Set<number>();
    for (const selection of editor.selections) {
      cursorLines.add(selection.active.line);
    }

    const pushUnderline = (finding: Finding): void => {
      const range = new vscode.Range(
        document.positionAt(finding.start),
        document.positionAt(finding.end),
      );
      const option: vscode.DecorationOptions = { range };
      if (finding.severity === 'error') underlineError.push(option);
      else if (finding.severity === 'info') underlineInfo.push(option);
      else underlineWarning.push(option);
    };

    let labelIndex = 0;
    while (labelIndex < capped.length) {
      const finding = capped[labelIndex] as Finding;
      const range = new vscode.Range(
        document.positionAt(finding.start),
        document.positionAt(finding.end),
      );
      if (background) backgrounds.push({ range });
      if (showMinimap) overviews.push({ range });

      if (finding.set === 'nonPrintable') {
        let groupEnd = finding.end;
        let count = 1;
        let next = labelIndex + 1;
        while (next < capped.length) {
          const candidate = capped[next] as Finding;
          if (candidate.set !== 'nonPrintable' || candidate.start !== groupEnd) break;
          groupEnd = candidate.end;
          count++;
          next++;
        }
        if ((mode === 'label' || mode === 'both') && ghostLabels) {
          const groupRange = new vscode.Range(
            document.positionAt(finding.start),
            document.positionAt(groupEnd),
          );
          const lines = new Set<number>();
          for (let line = groupRange.start.line; line <= groupRange.end.line; line++) {
            lines.add(line);
          }
          const nearCursor = [...lines].some((line) => cursorLines.has(line));
          if (!nearCursor) {
            const content = count > 1 ? `${finding.rule} ×${count}` : finding.rule;
            labels.push({
              range: groupRange,
              renderOptions: {
                after: {
                  contentText: content,
                  color: new vscode.ThemeColor('editorCodeLens.foreground'),
                  backgroundColor: new vscode.ThemeColor('editorWidget.background'),
                  border: '1px solid',
                  borderColor: new vscode.ThemeColor('editorWidget.border'),
                  margin: '0 0 0 0.2em',
                  fontStyle: 'italic',
                },
              },
            });
          }
        }
        labelIndex = next;
        continue;
      }

      if (mode === 'underline' || mode === 'both') {
        pushUnderline(finding);
      }
      labelIndex++;
    }

    editor.setDecorations(allTypes.underlineInfo, underlineInfo);
    editor.setDecorations(allTypes.underlineWarning, underlineWarning);
    editor.setDecorations(allTypes.underlineError, underlineError);
    editor.setDecorations(allTypes.label, labels);
    editor.setDecorations(allTypes.background, backgrounds);
    editor.setDecorations(allTypes.overview, overviews);

    if (refreshDiagnostics) {
      this.publishDiagnostics(document, findings);
    }
    if (vscode.window.activeTextEditor === editor) {
      this.updateStatusBar(editor, undefined, findings.length, findings.length > maxDecorations ? capped.length : undefined);
    }
  }

  private publishDiagnostics(
    document: vscode.TextDocument,
    findings: Finding[],
    forceClear = false,
  ): void {
    const cfg = this.getConfiguration(document.uri);
    const enabled = cfg.get<boolean>('diagnostics.enabled', true);
    if (!enabled || forceClear) {
      this.diagnostics.set(document.uri, []);
      return;
    }
    const minSeverity = cfg.get<Severity>('diagnostics.minSeverity', 'info');
    const minRank = SEVERITY_RANK[minSeverity] ?? 0;
    const entries: vscode.Diagnostic[] = [];
    for (const finding of findings) {
      if (SEVERITY_RANK[finding.severity] < minRank) continue;
      const range = new vscode.Range(
        document.positionAt(finding.start),
        document.positionAt(finding.end),
      );
      const severity =
        finding.severity === 'error'
          ? vscode.DiagnosticSeverity.Error
          : finding.severity === 'info'
            ? vscode.DiagnosticSeverity.Information
            : vscode.DiagnosticSeverity.Warning;
      const message =
        finding.set === 'out-of-profile'
          ? vscode.l10n.t(
              'Out of profile: {0}',
              formatCodepoint(finding.codepoint ?? 0),
            )
          : vscode.l10n.t('{0} ({1})', finding.label ?? finding.rule, finding.set);
      const diagnostic = new vscode.Diagnostic(range, message, severity);
      diagnostic.source = 'symbol-wand';
      diagnostic.code = finding.rule;
      entries.push(diagnostic);
    }
    this.diagnostics.set(document.uri, entries);
  }

  private updateStatusBar(
    editor: vscode.TextEditor | undefined,
    forced?: 'off' | 'error',
    count?: number,
    shown?: number,
  ): void {
    if (!editor) {
      this.statusBar.text = vscode.l10n.t('$(symbol-misc) Symbol Wand');
      this.statusBar.tooltip = vscode.l10n.t('No active editor');
      this.statusBar.show();
      return;
    }
    const document = editor.document;
    const folderState = this.folderFor(document.uri);
    if (forced === 'error' || (folderState && folderState.error && !folderState.config)) {
      this.statusBar.text = vscode.l10n.t('$(warning) Symbol Wand: error');
      this.statusBar.tooltip = folderState?.error ?? vscode.l10n.t('Configuration error');
      this.statusBar.show();
      return;
    }
    if (forced === 'off' || !this.inspectionEffective(document)) {
      this.statusBar.text = vscode.l10n.t('$(circle-slash) Symbol Wand: off');
      this.statusBar.tooltip = vscode.l10n.t('Inspection is off');
      this.statusBar.show();
      return;
    }
    const total = count ?? 0;
    const suffix = shown !== undefined ? ` (${shown})` : '';
    this.statusBar.text = vscode.l10n.t('$(symbol-misc) Symbol Wand: {0}{1}', total, suffix);
    this.statusBar.tooltip = vscode.l10n.t(
      'Findings: {0}. Click to open the list.',
      total,
    );
    this.statusBar.show();
  }

  // ---------------------------------------------------------------- hover and code actions

  private findingAtAsync(document: vscode.TextDocument, offset: number): Finding | null {
    const resolvedInfo = this.getResolved(document.uri);
    if (!resolvedInfo) return null;
    if (this.exceedsSizeLimit(document)) return null;
    const analysis = this.getAnalysis(document);
    if (analysis) {
      for (const finding of analysis.cache.findings) {
        if (finding.start <= offset && offset < finding.end) return finding;
      }
      if (!analysis.cache.partial) return null;
    }
    const text = document.getText();
    const findings = classify(text, resolvedInfo.config, resolvedInfo.resolved.state);
    for (const finding of findings) {
      if (finding.start <= offset && offset < finding.end) return finding;
    }
    return null;
  }

  private provideHover(
    document: vscode.TextDocument,
    position: vscode.Position,
  ): vscode.Hover | undefined {
    if (!this.inspectionEffective(document)) return undefined;
    if (this.isExcluded(document) || this.exceedsSizeLimit(document)) return undefined;
    const offset = document.offsetAt(position);
    const finding = this.findingAtAsync(document, offset);
    if (!finding) return undefined;

    const md = new vscode.MarkdownString();
    md.isTrusted = true;
    md.supportHtml = false;
    const lines: string[] = [];
    if (finding.set === 'out-of-profile') {
      lines.push(`**out-of-profile**`);
      lines.push(vscode.l10n.t('Out of profile, {0}', formatCodepoint(finding.codepoint ?? 0)));
    } else {
      lines.push(`**${finding.rule}**`);
      lines.push(vscode.l10n.t('Set: {0}', finding.set));
      lines.push(vscode.l10n.t('Severity: {0}', finding.severity));
      lines.push(vscode.l10n.t('Name: {0}', finding.label ?? ''));
      lines.push(vscode.l10n.t('Code: {0}', formatCodepoint(finding.codepoint ?? 0)));
      if (finding.set === 'nonPrintable') {
        lines.push(vscode.l10n.t('Occupies a position, UTF-16 length: {0}', finding.utf16Length));
      }
      lines.push(
        finding.replaceWith !== null
          ? vscode.l10n.t('Replacement: {0}', finding.replaceWith)
          : vscode.l10n.t('Replacement: not defined'),
      );
    }
    md.appendMarkdown(lines.join('  \n'));

    const actions: string[] = [];
    if (finding.set !== 'out-of-profile' && finding.recordId) {
      const arg = encodeURIComponent(
        JSON.stringify([{ uri: document.uri.toString(), recordId: finding.recordId, start: finding.start }]),
      );
      actions.push(
        `[${vscode.l10n.t('Allow in file')}](command:symbolWand.allowInFile?${arg})`,
      );
      actions.push(
        `[${vscode.l10n.t('Disable record')}](command:symbolWand.allowInWorkspace?${arg})`,
      );
    }
    if (finding.replaceWith !== null) {
      actions.push(
        `[${vscode.l10n.t('Preview replacement')}](command:symbolWand.previewReplace?${encodeURIComponent(
          JSON.stringify([{ uri: document.uri.toString(), start: finding.start }]),
        )})`,
      );
    }
    actions.push(
      `[${vscode.l10n.t('Details')}](command:symbolWand.openDocs)`,
    );
    md.appendMarkdown('\n\n' + actions.join(' · '));

    const range = new vscode.Range(
      document.positionAt(finding.start),
      document.positionAt(finding.end),
    );
    return new vscode.Hover(md, range);
  }

  private provideCodeActions(
    document: vscode.TextDocument,
    range: vscode.Range,
    context: vscode.CodeActionContext,
  ): vscode.CodeAction[] {
    void range;
    const actions: vscode.CodeAction[] = [];
    const seen = new Set<string>();
    for (const diagnostic of context.diagnostics) {
      if (diagnostic.source !== 'symbol-wand') continue;
      const rule = typeof diagnostic.code === 'string' ? diagnostic.code : '';
      if (!rule || seen.has(rule)) continue;
      seen.add(rule);
      const finding = this.findingAtAsync(document, document.offsetAt(diagnostic.range.start));
      if (!finding) continue;
      const arg: FindingArg = {
        uri: document.uri.toString(),
        recordId: finding.recordId ?? undefined,
        start: finding.start,
        end: finding.end,
      };
      if (finding.set === 'incorrect' && finding.replaceWith !== null) {
        const action = new vscode.CodeAction(
          vscode.l10n.t('Symbol Wand: replace {0} with "{1}"', finding.rule, finding.replaceWith),
          vscode.CodeActionKind.QuickFix,
        );
        action.command = {
          command: 'symbolWand.replaceFinding',
          title: vscode.l10n.t('Replace symbol'),
          arguments: [arg],
        };
        action.diagnostics = [diagnostic];
        actions.push(action);
      }
      if (finding.set !== 'out-of-profile' && finding.recordId) {
        const allowFile = new vscode.CodeAction(
          vscode.l10n.t('Symbol Wand: allow {0} in file', finding.rule),
          vscode.CodeActionKind.QuickFix,
        );
        allowFile.command = {
          command: 'symbolWand.allowInFile',
          title: vscode.l10n.t('Allow in file'),
          arguments: [arg],
        };
        actions.push(allowFile);
        const disable = new vscode.CodeAction(
          vscode.l10n.t('Symbol Wand: disable record {0}', finding.rule),
          vscode.CodeActionKind.QuickFix,
        );
        disable.command = {
          command: 'symbolWand.allowInWorkspace',
          title: vscode.l10n.t('Disable record'),
          arguments: [arg],
        };
        actions.push(disable);
      }
    }
    return actions;
  }

  // ---------------------------------------------------------------- commands

  private async toggleInspection(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const document = editor.document;
    const cfg = this.getConfiguration(document.uri);
    const globalEnabled = cfg.get<boolean>('enabled', true);
    const key = `symbolWand.inspect.${document.uri.toString()}`;
    const current = this.context.workspaceState.get<boolean>(key);
    const effective = current !== undefined ? current : globalEnabled;
    const next = !effective;
    await this.context.workspaceState.update(key, next);
    this.renderEditor(editor);
    this.updateStatusBar(editor);
  }

  private async showFindings(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      void vscode.window.showInformationMessage(vscode.l10n.t('No active editor.'));
      return;
    }
    const document = editor.document;
    const resolvedInfo = this.getResolved(document.uri);
    if (!resolvedInfo) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t('Symbol Wand: configuration unavailable.'),
      );
      return;
    }
    if (this.exceedsSizeLimit(document)) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t('File exceeds the size limit; inspection is disabled.'),
      );
      return;
    }
    const findings = classify(document.getText(), resolvedInfo.config, resolvedInfo.resolved.state);
    if (findings.length === 0) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t('No suspicious symbols found.'),
      );
      return;
    }
    const items: QuickPickFinding[] = findings.map((finding) => {
      const pos = document.positionAt(finding.start);
      const label = finding.set === 'out-of-profile' ? 'out-of-profile' : finding.rule;
      const name =
        finding.set === 'out-of-profile'
          ? formatCodepoint(finding.codepoint ?? 0)
          : finding.label ?? '';
      return {
        label: `${pos.line + 1}:${pos.character + 1}  ${label}  ${name}  ${finding.severity}`,
        description: finding.set === 'out-of-profile' ? 'out-of-profile' : finding.set,
        finding,
        buttons: [
          {
            iconPath: new vscode.ThemeIcon('copy'),
            tooltip: vscode.l10n.t('Copy symbol code'),
          },
          {
            iconPath: new vscode.ThemeIcon('circle-slash'),
            tooltip: vscode.l10n.t('Disable record'),
          },
          {
            iconPath: new vscode.ThemeIcon('go-to-file'),
            tooltip: vscode.l10n.t('Open record in configuration'),
          },
        ],
      };
    });

    const quickPick = vscode.window.createQuickPick<QuickPickFinding>();
    quickPick.items = items;
    quickPick.placeholder = vscode.l10n.t('Suspicious symbols: {0}', findings.length);
    quickPick.onDidAccept(() => {
      const selected = quickPick.selectedItems[0];
      quickPick.hide();
      if (selected?.finding) void this.revealFinding(document, selected.finding);
    });
    quickPick.onDidTriggerItemButton((event) => {
      const finding = event.item.finding;
      if (!finding) return;
      const buttonIndex = event.item.buttons?.indexOf(event.button) ?? -1;
      if (buttonIndex === 0) {
        void vscode.env.clipboard.writeText(formatCodepoint(finding.codepoint ?? 0));
      } else if (buttonIndex === 1) {
        if (finding.set !== 'out-of-profile' && finding.recordId) {
          void this.allowInWorkspace({
            uri: document.uri.toString(),
            recordId: finding.recordId,
            start: finding.start,
          });
        }
      } else if (buttonIndex === 2) {
        void this.openConfig({ uri: document.uri.toString() });
      }
    });
    quickPick.onDidHide(() => quickPick.dispose());
    quickPick.show();
  }

  private async revealFinding(document: vscode.TextDocument, finding: Finding): Promise<void> {
    const editor = await vscode.window.showTextDocument(document, {
      preview: false,
      preserveFocus: false,
    });
    const start = document.positionAt(finding.start);
    const end = document.positionAt(finding.end);
    editor.selection = new vscode.Selection(start, start);
    editor.revealRange(new vscode.Range(start, end), vscode.TextEditorRevealType.InCenter);
  }

  private async resolveTarget(arg: FindingArg | undefined): Promise<{
    document: vscode.TextDocument;
    recordId: string | null;
    finding: Finding | null;
  } | null> {
    if (arg?.uri) {
      const docUri = vscode.Uri.parse(arg.uri);
      const document =
        vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === docUri.toString()) ??
        (await vscode.workspace.openTextDocument(docUri));
      let finding: Finding | null = null;
      if (typeof arg.start === 'number') {
        finding = this.findingAtAsync(document, arg.start);
        if (!finding) {
          const resolvedInfo = this.getResolved(document.uri);
          if (resolvedInfo) {
            const all = classify(document.getText(), resolvedInfo.config, resolvedInfo.resolved.state);
            finding = all.find((item) => item.start === arg.start) ?? null;
          }
        }
      }
      return { document, recordId: arg.recordId ?? finding?.recordId ?? null, finding };
    }
    const editor = vscode.window.activeTextEditor;
    if (!editor) return null;
    const document = editor.document;
    const offset = document.offsetAt(editor.selection.active);
    const finding = this.findingAtAsync(document, offset);
    return { document, recordId: finding?.recordId ?? null, finding };
  }

  private async allowInFile(arg?: FindingArg): Promise<void> {
    const target = await this.resolveTarget(arg);
    if (!target || !target.recordId || !target.finding || target.finding.set === 'out-of-profile') {
      void vscode.window.showInformationMessage(
        vscode.l10n.t('This symbol cannot be allowed here.'),
      );
      return;
    }
    const key = this.fileDisabledKey(target.document.uri);
    const list = this.getFileDisabled(target.document.uri);
    if (!list.includes(target.recordId)) {
      await this.context.workspaceState.update(key, [...list, target.recordId]);
    }
    this.invalidateForDocument(target.document);
    this.renderVisibleEditors();
  }

  private async allowInWorkspace(arg?: FindingArg): Promise<void> {
    const target = await this.resolveTarget(arg);
    if (!target || !target.recordId || !target.finding || target.finding.set === 'out-of-profile') {
      void vscode.window.showInformationMessage(
        vscode.l10n.t('This symbol cannot be allowed here.'),
      );
      return;
    }
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t('Symbol Wand: workspace settings cannot be changed in Restricted Mode.'),
      );
      return;
    }
    const uri = target.document.uri;
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    const cfg = this.getConfiguration(uri);
    const current = cfg.get<string[]>('records.disabled', []);
    if (!current.includes(target.recordId)) {
      await cfg.update(
        'records.disabled',
        [...current, target.recordId],
        folder ? vscode.ConfigurationTarget.WorkspaceFolder : vscode.ConfigurationTarget.Workspace,
      );
    }
    this.invalidateForDocument(target.document);
    await this.reloadConfigs(false);
  }

  private async openConfig(arg?: FindingArg): Promise<void> {
    let uri: vscode.Uri | undefined;
    if (arg?.uri) {
      uri = vscode.Uri.parse(arg.uri);
    } else if (arg?.recordId && vscode.window.activeTextEditor) {
      uri = vscode.window.activeTextEditor.document.uri;
    } else {
      uri = vscode.window.activeTextEditor?.document.uri;
    }
    const state = uri ? this.folderFor(uri) : this.folders.values().next().value;
    if (!state || !state.configUri) {
      void vscode.window.showWarningMessage(vscode.l10n.t('Symbol Wand: configuration not found.'));
      return;
    }
    const document = await vscode.workspace.openTextDocument(state.configUri);
    await vscode.window.showTextDocument(document, { preview: true });
    if (!state.isCustom) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t('Opened the bundled configuration in read-only form.'),
      );
    }
  }

  private async openDocs(): Promise<void> {
    const uri = vscode.Uri.joinPath(this.context.extensionUri, 'docs', 'config.md');
    try {
      const document = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(document, { preview: true });
    } catch {
      void vscode.window.showWarningMessage(vscode.l10n.t('Symbol Wand: documentation not found.'));
    }
  }

  private async isReadOnly(document: vscode.TextDocument): Promise<boolean> {
    if (document.isUntitled) return false;
    try {
      const stat = await vscode.workspace.fs.stat(document.uri);
      if (typeof stat.permissions === 'number') {
        const permission = (vscode.FilePermission as { Readonly?: number }).Readonly;
        if (typeof permission === 'number' && (stat.permissions & permission) !== 0) {
          return true;
        }
      }
    } catch {
      return false;
    }
    return false;
  }

  private async runReplace(forcePreview: boolean): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      void vscode.window.showInformationMessage(vscode.l10n.t('No active editor.'));
      return;
    }
    const document = editor.document;
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t('Symbol Wand: replacement is unavailable in Restricted Mode.'),
      );
      return;
    }
    const resolvedInfo = this.getResolved(document.uri);
    if (!resolvedInfo) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t('Symbol Wand: configuration unavailable.'),
      );
      return;
    }
    const { config, resolved } = resolvedInfo;
    if (resolved.state.replaceCandidates.length === 0) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t('Symbol Wand: nothing to replace in the active profile.'),
      );
      return;
    }

    const cfg = this.getConfiguration(document.uri);
    if (await this.isReadOnly(document)) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t('Symbol Wand: the file is read-only.'),
      );
      return;
    }
    if (this.isExcluded(document)) {
      const proceed = await vscode.window.showWarningMessage(
        vscode.l10n.t('Symbol Wand: this file is in files.exclude. Continue with replacement?'),
        { modal: true },
        vscode.l10n.t('Continue'),
      );
      if (proceed !== vscode.l10n.t('Continue')) return;
    }
    const selection = editor.selections.find((item) => !item.isEmpty);
    const scopeIsDocument = !selection;
    let scopeStart: number;
    let scopeEnd: number;

    if (selection) {
      scopeStart = document.offsetAt(selection.start);
      scopeEnd = document.offsetAt(selection.end);
    } else {
      const defaultScope = cfg.get<string>('replace.defaultScope', 'selection');
      if (defaultScope !== 'document') {
        void vscode.window.showInformationMessage(
          vscode.l10n.t('Symbol Wand: select a fragment or enable document scope.'),
        );
        return;
      }
      if (this.exceedsSizeLimit(document)) {
        void vscode.window.showInformationMessage(
          vscode.l10n.t('Symbol Wand: file exceeds the size limit. Select a fragment to replace.'),
        );
        return;
      }
      scopeStart = 0;
      scopeEnd = document.getText().length;
    }

    const text = document.getText();
    const versionAtPlan = document.version;
    const plan = computeReplacePlan(text, config, resolved.state, scopeStart, scopeEnd);

    const previewSetting = forcePreview ? 'always' : cfg.get<string>('replace.preview', 'document');
    const needPreview =
      plan.total > 0 &&
      (previewSetting === 'always' || (previewSetting === 'document' && scopeIsDocument));

    if (needPreview) {
      const applied = await this.showPreview(document, plan);
      if (!applied) return;
    }

    if (plan.edits.length > 0) {
      if (document.version !== versionAtPlan) {
        void vscode.window.showWarningMessage(
          vscode.l10n.t('Symbol Wand: the document changed during replacement. Run the command again.'),
        );
        return;
      }
      const edit = new vscode.WorkspaceEdit();
      for (const item of plan.edits) {
        edit.replace(
          document.uri,
          new vscode.Range(document.positionAt(item.start), document.positionAt(item.end)),
          item.replacement,
        );
      }
      const ok = await vscode.workspace.applyEdit(edit);
      if (!ok) {
        void vscode.window.showErrorMessage(
          vscode.l10n.t('Symbol Wand: failed to apply replacement.'),
        );
        return;
      }
    }

    const report = this.buildReport(plan, cfg.get<boolean>('replace.reportUntouched', true));
    this.output.appendLine(report);
    void vscode.window.showInformationMessage(
      plan.total > 0
        ? vscode.l10n.t('Symbol Wand: replaced {0}. Report is in the Symbol Wand output channel.', plan.total)
        : vscode.l10n.t('Symbol Wand: no replacements made (0).'),
    );
    this.invalidateForDocument(document);
    const activeEditor = vscode.window.activeTextEditor;
    if (activeEditor && activeEditor.document.uri.toString() === document.uri.toString()) {
      this.renderEditor(activeEditor);
    }
  }

  private async showPreview(document: vscode.TextDocument, plan: ReplacePlan): Promise<boolean> {
    const previewName = document.uri.path.split('/').pop() ?? 'document';
    const previewUri = vscode.Uri.from({
      scheme: 'symbol-wand-preview',
      path: `/${previewName}`,
      query: `t=${Date.now()}`,
    });
    this.previewContents.set(previewUri.toString(), plan.fullAfter);
    await vscode.commands.executeCommand(
      'vscode.diff',
      document.uri,
      previewUri,
      vscode.l10n.t('{0} → Symbol Wand preview', previewName),
    );
    const applyLabel = vscode.l10n.t('Apply');
    const cancelLabel = vscode.l10n.t('Cancel');
    const choice = await vscode.window.showInformationMessage(
      vscode.l10n.t('Apply replacement? Changes: {0}.', plan.total),
      { modal: true },
      applyLabel,
      cancelLabel,
    );
    this.previewContents.delete(previewUri.toString());
    return choice === applyLabel;
  }

  private buildReport(plan: ReplacePlan, reportUntouched: boolean): string {
    const lines: string[] = [];
    lines.push(vscode.l10n.t('Replaced: {0}', plan.total));
    for (const item of plan.counts) {
      lines.push(`  ${item.id}  ${item.count}`);
    }
    if (reportUntouched) {
      lines.push('');
      lines.push(vscode.l10n.t('Untouched suspicious: {0}', plan.untouched.length));
      for (const finding of plan.untouched) {
        const position = offsetToPosition(plan.fullAfter, finding.start);
        const label =
          finding.set === 'out-of-profile'
            ? `out-of-profile (${formatCodepoint(finding.codepoint ?? 0)})`
            : finding.rule;
        lines.push(
          `  ${label}  ${vscode.l10n.t('line {0}, column {1}', position.line + 1, position.character + 1)}`,
        );
      }
    }
    return lines.join('\n');
  }

  private async replaceSingle(arg: FindingArg | undefined): Promise<void> {
    if (!vscode.workspace.isTrusted) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t('Symbol Wand: replacement is unavailable in Restricted Mode.'),
      );
      return;
    }
    if (!arg || !arg.uri || typeof arg.start !== 'number' || typeof arg.end !== 'number') return;
    const uri = vscode.Uri.parse(arg.uri);
    const document = vscode.workspace.textDocuments.find(
      (doc) => doc.uri.toString() === uri.toString(),
    );
    if (!document) return;
    const resolvedInfo = this.getResolved(uri);
    if (!resolvedInfo) return;
    const text = document.getText();
    const matches = classify(text, resolvedInfo.config, resolvedInfo.resolved.state);
    const finding = matches.find(
      (item) => item.start === arg.start && item.end === arg.end && item.set === 'incorrect',
    );
    if (!finding || finding.replaceWith === null) return;
    const edit = new vscode.WorkspaceEdit();
    edit.replace(
      uri,
      new vscode.Range(document.positionAt(finding.start), document.positionAt(finding.end)),
      finding.replaceWith,
    );
    const ok = await vscode.workspace.applyEdit(edit);
    if (!ok) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t('Symbol Wand: failed to apply replacement.'),
      );
    }
  }
}

function dedupeFindings(findings: Finding[]): Finding[] {
  const sorted = [...findings].sort((a, b) => a.start - b.start);
  const result: Finding[] = [];
  let lastEnd = -1;
  for (const finding of sorted) {
    if (finding.start < lastEnd) continue;
    result.push(finding);
    lastEnd = finding.end;
  }
  return result;
}
