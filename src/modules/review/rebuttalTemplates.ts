export type RebuttalTemplateKey = 'opening' | 'r1' | 'r2' | 'r3' | 'closing';

export interface RebuttalTemplate {
  body: string;
}

/** English academic phrasing is used inside the manuscript-facing draft itself;
 *  button labels and toasts are localized through review.* i18n keys. */
export const REBUTTAL_TEMPLATES: Record<RebuttalTemplateKey, RebuttalTemplate> = {
  opening: {
    body:
      '## Opening\n\n' +
      'We thank all reviewers for their careful reading and constructive feedback. Below we respond to each concern point by point and summarize the corresponding changes in the revision.\n\n',
  },
  r1: {
    body:
      '## Reviewer 1\n\n' +
      '### R1.1 — [Concern title]\n\n' +
      '**Response.** [Address the concern directly and concisely.]\n\n' +
      '**Changes in the revision.** [Section / table / figure updated.]\n\n',
  },
  r2: {
    body:
      '## Reviewer 2\n\n' +
      '### R2.1 — [Concern title]\n\n' +
      '**Response.** [Address the concern directly and concisely.]\n\n' +
      '**Changes in the revision.** [Section / table / figure updated.]\n\n',
  },
  r3: {
    body:
      '## Reviewer 3\n\n' +
      '### R3.1 — [Concern title]\n\n' +
      '**Response.** [Address the concern directly and concisely.]\n\n' +
      '**Changes in the revision.** [Section / table / figure updated.]\n\n',
  },
  closing: {
    body:
      '## Closing\n\n' +
      'We hope the revisions and clarifications address the reviewers’ concerns. We thank the reviewers again for their time and for helping us strengthen the paper.\n\n',
  },
};

export const REBUTTAL_TEMPLATE_ORDER: RebuttalTemplateKey[] = ['opening', 'r1', 'r2', 'r3', 'closing'];

export const REBUTTAL_STARTER: string = REBUTTAL_TEMPLATE_ORDER.map((key) => REBUTTAL_TEMPLATES[key].body).join('').trimEnd() + '\n';
