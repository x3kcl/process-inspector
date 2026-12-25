// The tutorials the Help dialog links (#933). tutorials.test.ts fails when docs/tutorials has a
// file without a line here.
export interface Tutorial {
  title: string
  /** File name in docs/tutorials. */
  file: string
  href: string
}

const BASE = 'https://github.com/x3kcl/process-inspector/blob/main/docs/tutorials/'

const tutorial = (title: string, file: string): Tutorial => ({ title, file, href: BASE + file })

/** In file order. They open in the public repository until a docs site exists. */
export const TUTORIALS: readonly Tutorial[] = [
  tutorial('1. Triage first look', '01-triage-first-look.md'),
  tutorial('2. Fix a failure class', '02-fix-a-failure-class.md'),
  tutorial('3. Incident lifecycle', '03-incident-lifecycle.md'),
  tutorial('4. Deep search and views', '04-deep-search-and-views.md'),
  tutorial('5. Instance surgery', '05-instance-surgery.md'),
  tutorial('6. Bulk with guardrails', '06-bulk-with-guardrails.md'),
  tutorial('7. Admin onboarding', '07-admin-onboarding.md'),
  tutorial('8. Handover and audit', '08-handover-and-audit.md'),
]
