export type TriageClassification = 'bug' | 'feature' | 'docs' | 'question' | 'duplicate';

export type TriageConfidence = 'HIGH' | 'MEDIUM' | 'LOW';

export type TriageCitation =
  | string
  | {
      path: string;
      line: number;
    }
  | {
      file: string;
      line: number;
    };

export interface TriageReport {
  issueNumber?: string | number;
  title?: string;
  baseSha: string;
  classification: TriageClassification;
  confidence: TriageConfidence;
  summary?: string;
  citations?: readonly TriageCitation[];
  codebaseCitations?: readonly TriageCitation[];
  groundedCitations?: readonly TriageCitation[];
  clarifyingQuestions?: readonly string[];
  questions?: readonly string[];
  [key: string]: unknown;
}

export function triageMarkerKey(issueNumber: string): string {
  return `triage-issue-${issueNumber}`;
}

function citationLabel(citation: TriageCitation): string {
  if (typeof citation === 'string') {
    return citation.trim();
  }

  const path = 'path' in citation ? citation.path : citation.file;
  return `${path}:${citation.line}`;
}

function citationList(report: TriageReport): string[] {
  const citations = report.citations ?? report.codebaseCitations ?? report.groundedCitations ?? [];
  return citations
    .map(citationLabel)
    .map((citation) => citation.trim())
    .filter(Boolean);
}

function questionList(report: TriageReport): string[] {
  const questions = report.clarifyingQuestions ?? report.questions ?? [];
  return questions.map((question) => question.trim()).filter(Boolean);
}

function hardStopReason(report: TriageReport): string | null {
  if (report.classification === 'question' || report.classification === 'duplicate') {
    return `Classification \`${report.classification}\` requires operator clarification or duplicate resolution before authoring.`;
  }

  if (report.confidence !== 'HIGH') {
    return `Confidence \`${report.confidence}\` is below HIGH; clarify the issue before authoring.`;
  }

  return null;
}

export function shouldHardStopBeforeAuthoring(report: TriageReport): boolean {
  return hardStopReason(report) !== null;
}

export function renderTriageCard(report: TriageReport): string {
  const citations = citationList(report);
  const questions = questionList(report).slice(0, 3);
  const omittedQuestions = Math.max(0, questionList(report).length - questions.length);
  const stopReason = hardStopReason(report);
  const lines = [
    '## Triage Card',
    '',
    `- **Classification:** \`${report.classification}\``,
    `- **Confidence:** \`${report.confidence}\``,
    `- **Base SHA:** \`${report.baseSha}\``,
  ];

  if (report.title) {
    lines.splice(3, 0, `- **Issue:** ${report.title}`);
  }

  if (report.summary) {
    lines.push(`- **Summary:** ${report.summary.trim()}`);
  }

  lines.push('');
  lines.push('### Grounded Citations');
  if (citations.length === 0) {
    lines.push('- None recorded.');
  } else {
    lines.push(...citations.map((citation) => `- \`${citation}\` at \`${report.baseSha}\``));
  }

  lines.push('');
  lines.push('### Clarifying Questions');
  if (questions.length === 0) {
    lines.push('- None.');
  } else {
    lines.push(...questions.map((question, index) => `${index + 1}. ${question}`));
    if (omittedQuestions > 0) {
      lines.push(`- ${omittedQuestions} additional question${omittedQuestions === 1 ? '' : 's'} omitted.`);
    }
  }

  lines.push('');
  if (stopReason !== null) {
    lines.push(`> **HARD STOP:** ${stopReason} Do not author a spec until this is resolved.`);
  } else {
    lines.push(
      '**Operator Next Action:** Comment `/aidevos spec` or apply the `aidevos/spec` label to authorize OpenSpec authoring.',
    );
  }

  return lines.join('\n');
}
