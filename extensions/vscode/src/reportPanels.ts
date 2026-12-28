/**
 * Reports shown in VS Code tabs: in remote windows, where this computer's browser can't open the extension
 * host's files, and wherever a browser didn't open. The tabs run no scripts. Browser-safe.
 */
import * as vscode from "vscode";
import type { ShownReport } from "./embedded";
import { reportPage } from "./embeddedCore";

export const REPORT_VIEW_TYPE = "comparecraft.report";

export class ReportPanels implements vscode.Disposable {
  private readonly panels = new Map<vscode.WebviewPanel, ShownReport>();

  show(report: ShownReport): void {
    const panel = vscode.window.createWebviewPanel(REPORT_VIEW_TYPE, report.title, vscode.ViewColumn.Active,
      { enableScripts: false, enableFindWidget: true, localResourceRoots: [] });
    panel.webview.html = reportPage(report);
    this.panels.set(panel, report);
    panel.onDidDispose(() => this.panels.delete(panel));
  }

  /** The report of the active report tab. */
  get active(): ShownReport | undefined {
    return [...this.panels].find(([panel]) => panel.active)?.[1];
  }

  /** Open report tabs; used by integration tests. */
  get all(): vscode.WebviewPanel[] {
    return [...this.panels.keys()];
  }

  dispose(): void {
    for (const panel of [...this.panels.keys()]) panel.dispose();
  }
}
