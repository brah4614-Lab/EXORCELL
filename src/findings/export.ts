// Local JSON and Markdown reports (Requirement 8.4). Pure functions; the UI downloads them as Blobs.
import { DETECTOR_COVERAGE, DETECTOR_NAMES, type DetectorId, type Finding } from './types.ts';

export interface ReportInput {
  readonly fileName: string;
  readonly sha256: string;
  readonly container: string;
  readonly findings: readonly Finding[];
  readonly detectorsRun: readonly DetectorId[];
  readonly calibration: readonly { sheet: string; rate: number | null; checked: number; lowConfidence: boolean }[];
  readonly appVersion: string;
}

export function toJsonReport(r: ReportInput): string {
  return JSON.stringify({
    tool: 'EXORCELL', version: r.appVersion, file: { name: r.fileName, sha256: r.sha256, container: r.container },
    processedLocally: true, detectorsRun: r.detectorsRun, calibration: r.calibration, findings: r.findings,
  }, null, 2);
}

const md = (s: string) => s.replace(/([\\`*_[\]|<>])/g, '\\$1').replace(/\n/g, ' ');

export function toMarkdownReport(r: ReportInput): string {
  const lines: string[] = [
    `# EXORCELL report: ${md(r.fileName)}`,
    '',
    `- SHA-256: \`${r.sha256}\``,
    `- Format: ${r.container.toUpperCase()}`,
    '- Processed locally in the browser: nothing was uploaded.',
    `- Detectors run: ${r.detectorsRun.map((d) => DETECTOR_NAMES[d]).join(', ')}`,
    '',
  ];
  if (r.calibration.length) {
    lines.push('## Evaluator calibration', '', '| Sheet | Agreement with cached values | Checked formulas |', '|---|---|---|');
    for (const c of r.calibration) {
      lines.push(`| ${md(c.sheet)} | ${c.rate === null ? 'n/a' : `${(c.rate * 100).toFixed(1)}%${c.lowConfidence ? ' (low confidence)' : ''}`} | ${c.checked} |`);
    }
    lines.push('');
  }
  lines.push(`## Findings (${r.findings.length})`, '');
  if (r.findings.length === 0) {
    lines.push('No possessions found. What the detectors do not cover:', '');
    for (const d of r.detectorsRun) lines.push(`- **${DETECTOR_NAMES[d]}**: ${DETECTOR_COVERAGE[d].doesNot}`);
  }
  r.findings.forEach((f, i) => {
    lines.push(`### ${i + 1}. ${md(f.title)}`, '',
      `- Confidence: **${f.confidence}**`, `- Detector: ${DETECTOR_NAMES[f.detector]}`,
      `- Location: ${md(f.sheet)}!${f.anchor}`, `- ID: \`${f.id}\``, '', md(f.explanation), '');
    if (f.suggestedFix) lines.push(`Suggested fix in ${f.suggestedFix.cell}: \`${f.suggestedFix.from}\` → \`${f.suggestedFix.to}\``, '');
    if (f.impact) {
      lines.push(`Impact on ${f.impact.cell}: ${md(String(f.impact.before))} → ${md(String(f.impact.after))}${f.impact.lowConfidence ? ' (low confidence)' : ''}`, '');
    }
    lines.push('<details><summary>Evidence</summary>', '', '```json', JSON.stringify(f.evidence, null, 2), '```', '', '</details>', '');
  });
  return lines.join('\n');
}
