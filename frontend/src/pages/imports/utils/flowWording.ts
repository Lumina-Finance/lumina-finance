import { createContext, useContext } from 'react'
import type { ActionName } from '@/api/action-status'
import type { LastImport } from '@/api/import-runs'
import type { ImportDataSource, ImportFlowKind } from '@/pages/imports/types'
import { MIGRATE_DATA_SOURCES } from '@/pages/imports/utils/rememberedSource'

/**
 * The words the shared parts of the import flows use for the act itself. They differ by page: the
 * import page adds the files a user already has, and the migrate page moves a whole history over
 * from another app
 */
export interface FlowWording {
  /** The act as a noun, as in "this import" */
  noun: string

  /** The act as a plural noun, as in "smaller imports" */
  plural: string

  /** The act as a noun at the start of a sentence or a label */
  nounCapital: string

  /** The act as a verb, as in "to import" */
  verb: string

  /** The act as a verb at the start of a sentence or a label */
  verbCapital: string

  /** What has been done, as in "was imported" */
  past: string

  /** What has been done, at the start of a label, as in "Imported" */
  pastCapital: string

  /** What is being done, as in "before importing again" */
  gerund: string

  /** What is being done, at the start of a label, as in "Importing" */
  gerundCapital: string

  /** What does it, as in "the importer takes up to" */
  agent: string

  /** The action the server can pause for this kind of flow. A pause greys the controls that start it */
  action: ActionName
}

export const IMPORT_WORDING: FlowWording = {
  noun: 'import',
  plural: 'imports',
  nounCapital: 'Import',
  verb: 'import',
  verbCapital: 'Import',
  past: 'imported',
  pastCapital: 'Imported',
  gerund: 'importing',
  gerundCapital: 'Importing',
  agent: 'importer',
  action: 'import_bank_file',
}

export const MIGRATE_WORDING: FlowWording = {
  noun: 'migration',
  plural: 'migrations',
  nounCapital: 'Migration',
  verb: 'migrate',
  verbCapital: 'Migrate',
  past: 'migrated',
  pastCapital: 'Migrated',
  gerund: 'migrating',
  gerundCapital: 'Migrating',
  agent: 'migrator',
  action: 'import_migration',
}

/** Gives the wording a flow uses: the migrate page's for the two apps a history moves over from */
export function getDataSourceWording(source: ImportDataSource): FlowWording {
  return MIGRATE_DATA_SOURCES.includes(source) ? MIGRATE_WORDING : IMPORT_WORDING
}

/** Gives the wording for a saved import by where it came from */
export function getSavedImportWording(source: LastImport['source']): FlowWording {
  return getDataSourceWording(source === 'actual_budget' ? 'actual' : source)
}

/**
 * Tells whether a saved import belongs on the page that uses the given wording
 *
 * The import page offers to undo the imports of files and the migrate page the migrations from other apps, so
 * neither shows the other's, and a CSV import is never offered for undoing under the words of a migration
 */
export function isSavedImportOfPage(source: LastImport['source'], pageWording: FlowWording): boolean {
  return getSavedImportWording(source).noun === pageWording.noun
}

/** Gives the wording a page uses for its flows */
export function getFlowWording(kind: ImportFlowKind): FlowWording {
  return kind === 'migrate' ? MIGRATE_WORDING : IMPORT_WORDING
}

/** Carries the page's wording down to the parts both pages share. They read the import's as the default */
export const FlowWordingContext = createContext<FlowWording>(IMPORT_WORDING)

/** Reads the wording of the page the part is shown on */
export function useFlowWording(): FlowWording {
  return useContext(FlowWordingContext)
}

/** Names the dropdown group that holds the actions beside a list of records, such as creating a new one */
export function getActionGroupLabel({ nounCapital }: FlowWording) {
  return `${nounCapital} action`
}

/**
 * Picks the words an undo is announced in
 *
 * The flow that was opened again is the one whose import was undone, so its words win. Where none
 * was, the undone import's own source gives them, since the last import can be one the other page
 * saved, and the page's own words are the last resort
 */
export function getUndoneWording(
  reopened: FlowWording | null,
  undoneSource: LastImport['source'] | undefined,
  pageWording: FlowWording,
): FlowWording {
  if (reopened) return reopened
  return undoneSource ? getSavedImportWording(undoneSource) : pageWording
}
