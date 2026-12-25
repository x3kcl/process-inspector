// Burn-down list of hand-rolled <table> markup (P-30e, #869): file (relative to src/) ->
// number of raw tables it still holds. rawTableGuard.test.ts fails when a file has more
// than its line allows, and when a line no longer matches the file.
// Remove your line (or lower its number) when you migrate a table to components/DataTable.
// Never add a line and never raise a number.
export const RAW_TABLES: Record<string, number> = {
  'admin/AdminAccessPage.tsx': 1,
  'admin/AdminEnginesPage.tsx': 1,
  'admin/EngineSystemPage.tsx': 1,
  'admin/RemediationDemandPage.tsx': 2,
  'case/CaseVersionsPage.tsx': 2,
  'catalog/DefinitionDetailPage.tsx': 2,
  'catalog/DefinitionsPage.tsx': 1,
  'catalog/DeploymentDetailPage.tsx': 1,
  'catalog/heat/HeatTab.tsx': 1,
  'components/StatusEvidenceModal.tsx': 1,
  'incidents/IncidentBreakdownTable.tsx': 1,
  'inspect/DefinitionVersionsPage.tsx': 1,
  'inspect/comparison/VariableDiffPane.tsx': 1,
  'inspect/tabs/AuditTab.tsx': 1,
  'inspect/tabs/DecisionsTab.tsx': 1,
  'inspect/tabs/ErrorsJobsTab.tsx': 2,
  'inspect/tabs/ParticipantsTab.tsx': 1,
  'inspect/tabs/TasksTab.tsx': 1,
  'inspect/variables/VariableLedger.tsx': 1,
  'jobs/JobsPage.tsx': 1,
  'ops/OpsDrawer.tsx': 1,
  'shell/ShortcutSheet.tsx': 1,
  'surgery/MappingEditor.tsx': 1,
  'surgery/RestartModal.tsx': 1,
  'tasks/PersonTaskSearchPage.tsx': 1,
  'tasks/TaskBrowsePage.tsx': 1,
}
