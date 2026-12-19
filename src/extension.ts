import * as vscode from 'vscode';
import { buildConfig, parseAllowed } from './core/config';
import {
  classify,
  compileConfig,
  CompiledConfig,
  formatAllowedToken,
  formatCodepoint,
} from './core/classify';
import { computeReplacePlan, offsetToPosition, ReplacePlan } from './core/replace';
import { matchesAnyGlob } from './core/glob';
import { ConfigError, Finding, SimpleConfig } from './core/types';

const SETTINGS_SECTION = 'symbol-wand';
const MAX_SIZE_KB = 2048;
const MAX_DECORATIONS = 2000;
const DIAGNOSTICS_DELAY_MS = 300;
const PARTIAL_THRESHOLD = 200_000;
const EXCLUDE_GLOBS = ['**/*.min.js', '**/*.map', '**/package-lock.json', '**/yarn.lock'];

interface ResolvedDocConfig {
  compiled: CompiledConfig;
  signature: string;
}

interface DocCache {
  version: number;
  signature: string;
  findings: Finding[];
  partial: boolean;
}

interface FindingArg {
  uri?: string;
  start?: number;
  end?: number;
}

type QuickPickFinding = vscode.QuickPickItem & { finding?: Finding };

export function activate(context: vscode.ExtensionContext): void {
  const controller = new Controller(context);
  context.subscriptions.push(controller);
  setTimeout(() => {
    controller.initialize();
  }, 0);
}

export function deactivate(): Promise<void> {
  return Promise.resolve();
}

class Controller implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  private readonly cache = new Map<string, DocCache>();
  private readonly renderTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly fullTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly diagnostics: vscode.DiagnosticCollection;
  private readonly output: vscode.OutputChannel;
  private readonly statusBar: vscode.StatusBarItem;
  private readonly previewContents = new Map<string, string>();
  private readonly shownErrors = new Set<string>();
  private readonly decorationTypes: {
    underlineWarning: vscode.TextEditorDecorationType;
    label: vscode.TextEditorDecorationType;
    overview: vscode.TextEditorDecorationType;
  };
  private initialized = false;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.diagnostics = vscode.languages.createDiagnosticCollection('symbol-wand');
    this.output = vscode.window.createOutputChannel('Symbol Wand');
    this.statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.statusBar.command = 'symbolWand.showFindings';

    this.decorationTypes = {
      underlineWarning: vscode.window.createTextEditorDecorationType({
        border: '1px dotted',
        borderColor: new vscode.ThemeColor('editorWarning.foreground'),
        borderRadius: '2px',
        overviewRulerColor: new vscode.ThemeColor('editorWarning.foreground'),
        overviewRulerLane: vscode.OverviewRulerLane.Right,
      }),
      label: vscode.window.createTextEditorDecorationType({}),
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

  initialize(): void {
    if (this.initialized) return;
    this.initialized = true;
    this.renderVisibleEditors();
  }

  dispose(): void {
    for (const timer of this.renderTimers.values()) clearTimeout(timer);
    for (const timer of this.fullTimers.values()) clearTimeout(timer);
    this.renderTimers.clear();
    this.fullTimers.clear();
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
        this.cache.delete(event.document.uri.toString());
        this.scheduleRender(event.document);
      }),
      vscode.workspace.onDidCloseTextDocument((document) => {
        this.cache.delete(document.uri.toString());
        this.diagnostics.delete(document.uri);
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(SETTINGS_SECTION)) {
          this.cache.clear();
          this.renderVisibleEditors();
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
    register('symbolWand.openConfig', () => this.openSettings());
    register('symbolWand.replaceFinding', (arg) => this.replaceSingle(arg as FindingArg | undefined));
    register('symbolWand.openDocs', () => this.openDocs());
  }

  // ---------------------------------------------------------------- configuration

  private getConfiguration(uri: vscode.Uri | undefined): vscode.WorkspaceConfiguration {
    return vscode.workspace.getConfiguration(SETTINGS_SECTION, uri);
  }

  private fileAllowedKey(uri: vscode.Uri): string {
    return `symbolWand.allowed.${uri.toString()}`;
  }

  private getFileAllowed(uri: vscode.Uri): string[] {
    return this.context.workspaceState.get<string[]>(this.fileAllowedKey(uri), []);
  }

  private getResolvedConfig(uri: vscode.Uri): ResolvedDocConfig {
    const cfg = this.getConfiguration(uri);
    const allowedRaw = cfg.get<unknown>('allowed') ?? [];
    const replaceRaw = cfg.get<unknown>('replace') ?? [];
    const base = buildConfig(allowedRaw, replaceRaw);
    const fileSpecs = this.getFileAllowed(uri);
    const fileParsed = parseAllowed(fileSpecs);
    this.reportConfigErrors(uri, [...base.errors, ...fileParsed.errors]);
    const combined: SimpleConfig = {
      allowed: [...base.config.allowed, ...fileParsed.ranges],
      replace: base.config.replace,
    };
    return {
      compiled: compileConfig(combined),
      signature: JSON.stringify([allowedRaw, replaceRaw, fileSpecs]),
    };
  }

  private reportConfigErrors(uri: vscode.Uri, errors: ConfigError[]): void {
    for (const error of errors) {
      const message = this.formatConfigError(error);
      const key = `${uri.toString()}|${message}`;
      if (this.shownErrors.has(key)) continue;
      this.shownErrors.add(key);
      this.output.appendLine(message);
      void vscode.window.showWarningMessage(vscode.l10n.t('Symbol Wand: {0}', message));
    }
  }

  private formatConfigError(error: ConfigError): string {
    const detail = error.detail ?? '';
    switch (error.code) {
      case 'notArray':
        return vscode.l10n.t('Setting {0} must be an array.', detail);
      case 'invalidAllowedEntry':
        return vscode.l10n.t('Invalid allowed entry: {0}', detail);
      case 'invalidAllowedToken':
        return vscode.l10n.t('Invalid allowed range: {0}', detail);
      case 'invalidReplaceEntry':
        return vscode.l10n.t('Invalid replacement rule: {0}', detail);
      case 'missingLabel':
        return vscode.l10n.t('Replacement rule has no label: {0}', detail);
      case 'invalidCodepoints':
        return vscode.l10n.t('Replacement rule {0}: codepoints must be a non-empty array', detail);
      case 'invalidCodepoint':
        return vscode.l10n.t('Replacement rule {0}: codepoint must be hex like U+XXXX or xXXXX', detail);
      case 'emptyReplaceWith':
        return vscode.l10n.t('Replacement rule {0}: replaceWith must not be empty', detail);
    }
  }

  // ---------------------------------------------------------------- inspection

  private inspectionEffective(document: vscode.TextDocument): boolean {
    const override = this.context.workspaceState.get<boolean>(
      `symbolWand.inspect.${document.uri.toString()}`,
    );
    return override !== undefined ? override : true;
  }

  private isExcluded(document: vscode.TextDocument): boolean {
    const relative = vscode.workspace.asRelativePath(document.uri, false);
    return matchesAnyGlob(relative, EXCLUDE_GLOBS) || matchesAnyGlob(document.uri.path, EXCLUDE_GLOBS);
  }

  private exceedsSizeLimit(document: vscode.TextDocument): boolean {
    return document.getText().length > MAX_SIZE_KB * 1024;
  }

  private getAnalysis(
    document: vscode.TextDocument,
    editor?: vscode.TextEditor,
  ): { resolved: ResolvedDocConfig; findings: Finding[]; partial: boolean } | null {
    if (this.exceedsSizeLimit(document) || this.isExcluded(document)) return null;
    const resolved = this.getResolvedConfig(document.uri);
    const uriKey = document.uri.toString();
    const cached = this.cache.get(uriKey);
    if (cached && cached.version === document.version && cached.signature === resolved.signature) {
      if (cached.partial) this.scheduleFullAnalysis(document);
      return { resolved, findings: cached.findings, partial: cached.partial };
    }

    const text = document.getText();
    if (text.length > PARTIAL_THRESHOLD) {
      const targetEditor =
        editor ?? vscode.window.visibleTextEditors.find((item) => item.document.uri.toString() === uriKey);
      const ranges = targetEditor?.visibleRanges ?? [];
      if (ranges.length > 0) {
        const findings: Finding[] = [];
        for (const range of ranges) {
          const start = document.offsetAt(range.start);
          const end = document.offsetAt(range.end);
          const slice = text.slice(start, end);
          for (const finding of classify(slice, resolved.compiled)) {
            findings.push({
              ...finding,
              start: finding.start + start,
              end: finding.end + start,
            });
          }
        }
        const deduped = dedupeFindings(findings);
        this.cache.set(uriKey, {
          version: document.version,
          signature: resolved.signature,
          findings: deduped,
          partial: true,
        });
        this.scheduleFullAnalysis(document);
        return { resolved, findings: deduped, partial: true };
      }
    }

    const findings = classify(text, resolved.compiled);
    this.cache.set(uriKey, {
      version: document.version,
      signature: resolved.signature,
      findings,
      partial: false,
    });
    return { resolved, findings, partial: false };
  }

  private scheduleFullAnalysis(document: vscode.TextDocument): void {
    const uriKey = document.uri.toString();
    if (this.fullTimers.has(uriKey)) return;
    const requestedVersion = document.version;
    const timer = setTimeout(() => {
      this.fullTimers.delete(uriKey);
      if (document.version !== requestedVersion) return;
      if (this.exceedsSizeLimit(document) || this.isExcluded(document)) return;
      const resolved = this.getResolvedConfig(document.uri);
      const findings = classify(document.getText(), resolved.compiled);
      this.cache.set(uriKey, {
        version: document.version,
        signature: resolved.signature,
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

  private scheduleRender(document: vscode.TextDocument, delay?: number): void {
    const uriKey = document.uri.toString();
    const existing = this.renderTimers.get(uriKey);
    if (existing !== undefined) clearTimeout(existing);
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
    }, Math.max(0, delay ?? DIAGNOSTICS_DELAY_MS));
    this.renderTimers.set(uriKey, timer);
  }

  private renderVisibleEditors(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      this.renderEditor(editor);
    }
    this.updateStatusBar(vscode.window.activeTextEditor);
  }

  private renderEditor(editor: vscode.TextEditor): void {
    const document = editor.document;
    const clearAll = (): void => {
      for (const type of Object.values(this.decorationTypes)) {
        editor.setDecorations(type, []);
      }
    };

    if (!this.inspectionEffective(document)) {
      clearAll();
      this.publishDiagnostics(document, []);
      if (vscode.window.activeTextEditor === editor) this.updateStatusBar(editor, 'off');
      return;
    }

    const analysis = this.getAnalysis(document, editor);
    if (!analysis) {
      clearAll();
      this.publishDiagnostics(document, []);
      if (vscode.window.activeTextEditor === editor) this.updateStatusBar(editor, 'off');
      return;
    }

    const findings = analysis.findings;
    const capped = findings.slice(0, MAX_DECORATIONS);
    const underlines: vscode.DecorationOptions[] = [];
    const labels: vscode.DecorationOptions[] = [];
    const overviews: vscode.DecorationOptions[] = [];

    const cursorLines = new Set<number>();
    for (const selection of editor.selections) cursorLines.add(selection.active.line);

    let index = 0;
    while (index < capped.length) {
      const finding = capped[index] as Finding;
      const range = new vscode.Range(
        document.positionAt(finding.start),
        document.positionAt(finding.end),
      );
      underlines.push({ range });
      overviews.push({ range });

      if (finding.invisible) {
        let groupEnd = finding.end;
        let count = 1;
        let next = index + 1;
        while (next < capped.length) {
          const candidate = capped[next] as Finding;
          if (!candidate.invisible || candidate.start !== groupEnd) break;
          groupEnd = candidate.end;
          count++;
          next++;
        }
        const groupRange = new vscode.Range(
          document.positionAt(finding.start),
          document.positionAt(groupEnd),
        );
        const nearCursor =
          cursorLines.has(groupRange.start.line) || cursorLines.has(groupRange.end.line);
        if (!nearCursor) {
          const name = this.findingName(finding);
          const content = count > 1 ? `${name} ×${count}` : name;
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
        index = next;
        continue;
      }
      index++;
    }

    editor.setDecorations(this.decorationTypes.underlineWarning, underlines);
    editor.setDecorations(this.decorationTypes.label, labels);
    editor.setDecorations(this.decorationTypes.overview, overviews);
    this.publishDiagnostics(document, findings);
    if (vscode.window.activeTextEditor === editor) {
      this.updateStatusBar(editor, undefined, findings.length, findings.length > MAX_DECORATIONS ? capped.length : undefined);
    }
  }

  private findingName(finding: Finding): string {
    return finding.label ?? formatCodepoint(finding.codepoint);
  }

  private publishDiagnostics(document: vscode.TextDocument, findings: Finding[]): void {
    const entries: vscode.Diagnostic[] = [];
    for (const finding of findings) {
      const range = new vscode.Range(
        document.positionAt(finding.start),
        document.positionAt(finding.end),
      );
      const message =
        finding.kind === 'replace'
          ? vscode.l10n.t('{0}: replace with "{1}"', finding.label ?? finding.rule, finding.replaceWith ?? '')
          : vscode.l10n.t('Not in allowed list: {0}', formatCodepoint(finding.codepoint));
      const diagnostic = new vscode.Diagnostic(range, message, vscode.DiagnosticSeverity.Warning);
      diagnostic.source = 'symbol-wand';
      diagnostic.code = finding.rule;
      entries.push(diagnostic);
    }
    this.diagnostics.set(document.uri, entries);
  }

  private updateStatusBar(
    editor: vscode.TextEditor | undefined,
    forced?: 'off',
    count?: number,
    shown?: number,
  ): void {
    if (!editor) {
      this.statusBar.text = vscode.l10n.t('$(symbol-misc) Symbol Wand');
      this.statusBar.tooltip = vscode.l10n.t('No active editor');
      this.statusBar.show();
      return;
    }
    if (forced === 'off' || !this.inspectionEffective(editor.document)) {
      this.statusBar.text = vscode.l10n.t('$(circle-slash) Symbol Wand: off');
      this.statusBar.tooltip = vscode.l10n.t('Inspection is off');
      this.statusBar.show();
      return;
    }
    const total = count ?? 0;
    const suffix = shown !== undefined ? ` (${shown})` : '';
    this.statusBar.text = vscode.l10n.t('$(symbol-misc) Symbol Wand: {0}{1}', total, suffix);
    this.statusBar.tooltip = vscode.l10n.t('Findings: {0}. Click to open the list.', total);
    this.statusBar.show();
  }

  // ---------------------------------------------------------------- hover and code actions

  private findingAtAsync(document: vscode.TextDocument, offset: number): Finding | null {
    if (!this.inspectionEffective(document)) return null;
    if (this.exceedsSizeLimit(document) || this.isExcluded(document)) return null;
    const analysis = this.getAnalysis(document);
    if (analysis) {
      for (const finding of analysis.findings) {
        if (finding.start <= offset && offset < finding.end) return finding;
      }
      if (!analysis.partial) return null;
    }
    const resolved = this.getResolvedConfig(document.uri);
    const findings = classify(document.getText(), resolved.compiled);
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
    if (this.exceedsSizeLimit(document) || this.isExcluded(document)) return undefined;
    const offset = document.offsetAt(position);
    const finding = this.findingAtAsync(document, offset);
    if (!finding) return undefined;

    const md = new vscode.MarkdownString();
    md.isTrusted = true;
    md.supportHtml = false;
    const lines: string[] = [];
    if (finding.kind === 'replace') {
      lines.push(`**${finding.rule}**`);
      lines.push(vscode.l10n.t('Code: {0}', formatCodepoint(finding.codepoint)));
      lines.push(vscode.l10n.t('Replacement: {0}', finding.replaceWith ?? ''));
    } else {
      lines.push('**not-allowed**');
      lines.push(vscode.l10n.t('Not in allowed list: {0}', formatCodepoint(finding.codepoint)));
      lines.push(vscode.l10n.t('Code: {0}', formatCodepoint(finding.codepoint)));
    }
    if (finding.invisible) {
      lines.push(vscode.l10n.t('Occupies a position, UTF-16 length: {0}', finding.utf16Length));
    }
    md.appendMarkdown(lines.join('  \n'));

    const arg = encodeURIComponent(
      JSON.stringify([{ uri: document.uri.toString(), start: finding.start, end: finding.end }]),
    );
    const actions: string[] = [
      `[${vscode.l10n.t('Allow in file')}](command:symbolWand.allowInFile?${arg})`,
      `[${vscode.l10n.t('Allow in workspace')}](command:symbolWand.allowInWorkspace?${arg})`,
    ];
    if (finding.replaceWith !== null) {
      actions.push(
        `[${vscode.l10n.t('Preview replacement')}](command:symbolWand.previewReplace?${encodeURIComponent(
          JSON.stringify([{ uri: document.uri.toString(), start: finding.start }]),
        )})`,
      );
    }
    actions.push(`[${vscode.l10n.t('Details')}](command:symbolWand.openDocs)`);
    md.appendMarkdown('\n\n' + actions.join(' · '));

    const range = new vscode.Range(
      document.positionAt(finding.start),
      document.positionAt(finding.end),
    );
    return new vscode.Hover(md, range);
  }

  private provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range,
    context: vscode.CodeActionContext,
  ): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];
    const seen = new Set<string>();
    for (const diagnostic of context.diagnostics) {
      if (diagnostic.source !== 'symbol-wand') continue;
      const rule = typeof diagnostic.code === 'string' ? diagnostic.code : '';
      if (!rule || seen.has(rule)) continue;
      seen.add(rule);
      const finding = this.findingAtAsync(document, document.offsetAt(diagnostic.range.start));
      if (!finding) continue;
      const arg: FindingArg = { uri: document.uri.toString(), start: finding.start, end: finding.end };
      if (finding.replaceWith !== null) {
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
      const allowWorkspace = new vscode.CodeAction(
        vscode.l10n.t('Symbol Wand: allow {0} in workspace', finding.rule),
        vscode.CodeActionKind.QuickFix,
      );
      allowWorkspace.command = {
        command: 'symbolWand.allowInWorkspace',
        title: vscode.l10n.t('Allow in workspace'),
        arguments: [arg],
      };
      actions.push(allowWorkspace);
    }
    return actions;
  }

  // ---------------------------------------------------------------- commands

  private async toggleInspection(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const document = editor.document;
    const key = `symbolWand.inspect.${document.uri.toString()}`;
    const effective = this.inspectionEffective(document);
    await this.context.workspaceState.update(key, !effective);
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
    if (this.exceedsSizeLimit(document)) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t('File exceeds the size limit; inspection is disabled.'),
      );
      return;
    }
    const resolved = this.getResolvedConfig(document.uri);
    const findings = classify(document.getText(), resolved.compiled);
    if (findings.length === 0) {
      void vscode.window.showInformationMessage(vscode.l10n.t('No suspicious symbols found.'));
      return;
    }
    const items: QuickPickFinding[] = findings.map((finding) => {
      const pos = document.positionAt(finding.start);
      return {
        label: `${pos.line + 1}:${pos.character + 1}  ${finding.rule}  ${this.findingName(finding)}  warning`,
        description: finding.kind === 'replace' ? finding.kind : 'not-allowed',
        finding,
        buttons: [
          {
            iconPath: new vscode.ThemeIcon('copy'),
            tooltip: vscode.l10n.t('Copy symbol code'),
          },
          {
            iconPath: new vscode.ThemeIcon('circle-slash'),
            tooltip: vscode.l10n.t('Allow in workspace'),
          },
          {
            iconPath: new vscode.ThemeIcon('gear'),
            tooltip: vscode.l10n.t('Open settings'),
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
        void vscode.env.clipboard.writeText(formatCodepoint(finding.codepoint));
      } else if (buttonIndex === 1) {
        void this.allowInWorkspace({
          uri: document.uri.toString(),
          start: finding.start,
          end: finding.end,
        });
      } else if (buttonIndex === 2) {
        void this.openSettings();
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
    finding: Finding | null;
  } | null> {
    if (arg?.uri) {
      const docUri = vscode.Uri.parse(arg.uri);
      const document =
        vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === docUri.toString()) ??
        (await vscode.workspace.openTextDocument(docUri));
      if (typeof arg.start === 'number') {
        const finding = this.findingAtAsync(document, arg.start);
        if (finding) return { document, finding };
        const resolved = this.getResolvedConfig(document.uri);
        const all = classify(document.getText(), resolved.compiled);
        return { document, finding: all.find((item) => item.start === arg.start) ?? null };
      }
      return { document, finding: null };
    }
    const editor = vscode.window.activeTextEditor;
    if (!editor) return null;
    const document = editor.document;
    const offset = document.offsetAt(editor.selection.active);
    return { document, finding: this.findingAtAsync(document, offset) };
  }

  private async allowInFile(arg?: FindingArg): Promise<void> {
    const target = await this.resolveTarget(arg);
    if (!target || !target.finding) {
      void vscode.window.showInformationMessage(vscode.l10n.t('Place the cursor on a finding first.'));
      return;
    }
    const token = formatAllowedToken(target.finding.codepoint);
    const key = this.fileAllowedKey(target.document.uri);
    const list = this.getFileAllowed(target.document.uri);
    if (!list.includes(token)) {
      await this.context.workspaceState.update(key, [...list, token]);
    }
    this.cache.delete(target.document.uri.toString());
    this.renderVisibleEditors();
  }

  private async allowInWorkspace(arg?: FindingArg): Promise<void> {
    const target = await this.resolveTarget(arg);
    if (!target || !target.finding) {
      void vscode.window.showInformationMessage(vscode.l10n.t('Place the cursor on a finding first.'));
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
    const current = cfg.get<string[]>('allowed', []);
    const token = formatAllowedToken(target.finding.codepoint);
    if (!current.includes(token)) {
      await cfg.update(
        'allowed',
        [...current, token],
        folder ? vscode.ConfigurationTarget.WorkspaceFolder : vscode.ConfigurationTarget.Workspace,
      );
    }
    this.cache.delete(uri.toString());
    this.renderVisibleEditors();
  }

  private async openSettings(): Promise<void> {
    await vscode.commands.executeCommand('workbench.action.openSettings', SETTINGS_SECTION);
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
    const resolved = this.getResolvedConfig(document.uri);
    if (resolved.compiled.replaceRules.length === 0) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t('Symbol Wand: no replacement rules configured.'),
      );
      return;
    }
    if (await this.isReadOnly(document)) {
      void vscode.window.showWarningMessage(vscode.l10n.t('Symbol Wand: the file is read-only.'));
      return;
    }
    if (this.isExcluded(document)) {
      const proceed = await vscode.window.showWarningMessage(
        vscode.l10n.t('Symbol Wand: this file is in the exclusion list. Continue with replacement?'),
        { modal: true },
        vscode.l10n.t('Continue'),
      );
      if (proceed !== vscode.l10n.t('Continue')) return;
    }

    const selection = editor.selections.find((item) => !item.isEmpty);
    let scopeStart: number;
    let scopeEnd: number;
    if (selection) {
      scopeStart = document.offsetAt(selection.start);
      scopeEnd = document.offsetAt(selection.end);
    } else {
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
    const plan = computeReplacePlan(text, resolved.compiled, scopeStart, scopeEnd);

    if (forcePreview && plan.total > 0) {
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

    const report = this.buildReport(plan);
    this.output.appendLine(report);
    void vscode.window.showInformationMessage(
      plan.total > 0
        ? vscode.l10n.t('Symbol Wand: replaced {0}. Report is in the Symbol Wand output channel.', plan.total)
        : vscode.l10n.t('Symbol Wand: no replacements made (0).'),
    );
    this.cache.delete(document.uri.toString());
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

  private buildReport(plan: ReplacePlan): string {
    const lines: string[] = [];
    lines.push(vscode.l10n.t('Replaced: {0}', plan.total));
    for (const item of plan.counts) {
      lines.push(`  ${item.label}  ${item.count}`);
    }
    lines.push('');
    lines.push(vscode.l10n.t('Untouched suspicious: {0}', plan.untouched.length));
    for (const finding of plan.untouched) {
      const position = offsetToPosition(plan.fullAfter, finding.start);
      const label =
        finding.kind === 'replace'
          ? finding.label ?? finding.rule
          : `not-allowed (${formatCodepoint(finding.codepoint)})`;
      lines.push(
        `  ${label}  ${vscode.l10n.t('line {0}, column {1}', position.line + 1, position.character + 1)}`,
      );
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
    const resolved = this.getResolvedConfig(uri);
    const findings = classify(document.getText(), resolved.compiled);
    const finding = findings.find(
      (item) => item.start === arg.start && item.end === arg.end && item.kind === 'replace',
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
