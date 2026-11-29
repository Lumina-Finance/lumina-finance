import type { Tag } from '@/api/tags'
import type { TransactionImportTagMapping } from '@/api/transaction-imports'
import type { DropdownOption } from '@/components/dropdown/Dropdown'
import { getNameKey } from '@/api/shared/nameKey'
import {
  CREATE_TAG_VALUE,
  getTooManyMappingsError,
  IMPORT_TAG_NAME_MAX_LENGTH,
  MAX_IMPORT_MAPPINGS,
  SKIP_TAG_VALUE,
} from '@/pages/imports/constants'
import { getActionGroupLabel, IMPORT_WORDING, type FlowWording } from './flowWording'
import { buildImportNameMappings, getImportNameAnswer, getImportNameRowState } from './nameMatching'

/**
 * Builds the answers the tag step offers for one tag name
 *
 * The tags offered are the ones the file's own values already match, plus whatever a search turned
 * up, since the page never holds every tag a person has
 *
 * @param tags - Tags to offer, from the file's matches and from the current search
 * @param pickedLabelsById - What tags already picked are called, so one chosen through the search
 *   stays offerable once the search that found it is cleared
 */
export function buildImportTagOptions(
  tags: Tag[],
  pickedLabelsById: Record<string, string> = {},
  wording: FlowWording = IMPORT_WORDING,
): DropdownOption[] {
  const labelsById = new Map(Object.entries(pickedLabelsById))
  for (const tag of tags) labelsById.set(tag.id, tag.name)
  const actionGroup = getActionGroupLabel(wording)

  return [
    { value: CREATE_TAG_VALUE, label: 'Create new tag', group: actionGroup },
    { value: SKIP_TAG_VALUE, label: 'Skip', group: actionGroup },
    ...[...labelsById.entries()]
      .sort(([, first], [, second]) => first.localeCompare(second))
      .map(([id, label]) => ({
        value: id,
        label,
        group: 'Existing tags',
      })),
  ]
}

/**
 * What one tag name resolves to once the file's matches and the user's answer are both read
 *
 * @param answer - What the user chose for it, blank where they left it alone
 * @param matched - The tag the value already matches, if any
 */
export function getImportTagRowState(answer: string, matched: Tag | undefined) {
  return getImportNameRowState(answer, Boolean(matched), CREATE_TAG_VALUE, SKIP_TAG_VALUE)
}

/** What the tag step holds, which the commit payload and the preview are both worked out from */
export type ImportTagAnswers = {
  /** One tag name per tag the file resolves to */
  importedTags: string[]

  /** The tags the file's values already match */
  matchedTagByKey: Map<string, Tag>

  /** What the user chose for each value, blank where they left it alone */
  tagMappings: Record<string, string>

  /** The name the user wrote for a value being created */
  tagCreateNames: Record<string, string>
}

/** The tag step's answers with what each tag on offer is called, which the preview shows the tag by */
export type PreviewTagAnswers = ImportTagAnswers & { tagLabelById: Map<string, string> }

/**
 * Lists the tags a journal export's rows carry, one entry for each tag they resolve to
 *
 * Names differing only in capitals are one tag, so the first spelling stands for them all, as it
 * does for the tags of a CSV file
 *
 * @param rowTagNames - The tag names each row states
 */
export function getJournalImportedTags(rowTagNames: Iterable<string[]>) {
  const tags = new Map<string, string>()
  for (const names of rowTagNames) {
    for (const name of names) {
      const key = getNameKey(name)
      if (!tags.has(key)) tags.set(key, name)
    }
  }
  return [...tags.values()]
}

/**
 * Builds the tag answers the commit payload carries, refusing a file with more different tags than
 * one import may carry before the page asks anything about them
 *
 * @param answers - What the tag step holds, absent where the file has no tags to answer
 * @param addError - Records a reason the import cannot be sent
 * @param wording - The words of the page the import runs on, used for the reasons
 */
export function buildImportTagPayload(
  answers: ImportTagAnswers | undefined,
  addError: (message: string) => void,
  wording: FlowWording = IMPORT_WORDING,
) {
  if (!answers) return []

  if (answers.importedTags.length > MAX_IMPORT_MAPPINGS) {
    addError(getTooManyMappingsError('tag', answers.importedTags.length, wording))
  }

  const built = buildImportTagMappings(answers, wording)
  for (const message of built.errors) addError(message)
  return built.mappings
}

/**
 * Builds the tag answers the commit payload carries
 *
 * @param importedTags - One tag name per tag the file resolves to
 * @param matchedTagByKey - The tags the file's values already match
 * @param tagMappings - What the user chose for each value, blank where they left it alone
 * @param tagCreateNames - The name the user wrote for a value being created
 * @param wording - The words of the page the import runs on, used for the errors
 */
export function buildImportTagMappings(
  { importedTags, matchedTagByKey, tagMappings, tagCreateNames }: ImportTagAnswers,
  wording: FlowWording = IMPORT_WORDING,
) {
  return buildImportNameMappings<Tag, TransactionImportTagMapping>({
    values: importedTags,
    matchedByKey: matchedTagByKey,
    answers: tagMappings,
    createNames: tagCreateNames,
    createValue: CREATE_TAG_VALUE,
    skipValue: SKIP_TAG_VALUE,
    noun: 'tag',
    buildChosen: (source, id) => ({ source, tag_id: id }),

    // A tag is written under the capitals it is given, so Travel typed for TRAVEL is a correction
    keepsCapitalCorrections: true,
    maxNameLength: IMPORT_TAG_NAME_MAX_LENGTH,
    wording,
  })
}

/**
 * Says what is wrong with the name a new tag would be created under, if anything
 *
 * @param name - The name as typed
 * @returns A short reason, or an empty string where the name can be used
 */
export function getImportTagCreateNameError(name: string) {
  const trimmed = name.trim()
  if (!trimmed) return 'The new tag needs a name before it can be created. Enter one.'
  if ([...trimmed].length > IMPORT_TAG_NAME_MAX_LENGTH) {
    return `This tag name is too long to be created, since a tag name can have at most ${IMPORT_TAG_NAME_MAX_LENGTH} characters. Shorten it.`
  }
  return ''
}

/**
 * Works out the tags one previewed row will carry, once the user's tag answers are read
 *
 * A skipped name is left off, a name pointed at a tag or corrected shows that tag's name, and a name
 * the file matches shows the tag it matches. Names that end up as one tag show once
 *
 * @param rowTagNames - The tag names the row states
 * @param answers - What the tag step holds
 * @param answers.importedTags - One name per tag the file resolves to, which answers are held under
 * @param answers.matchedTagByKey - The tags the file's values already match
 * @param answers.tagMappings - What the user chose for each value, blank where they left it alone
 * @param answers.tagCreateNames - The name the user wrote for a value being created
 * @param answers.tagLabelById - What each tag on offer is called
 */
export function getPreviewTagNames(
  rowTagNames: string[],
  { importedTags, matchedTagByKey, tagMappings, tagCreateNames, tagLabelById }: PreviewTagAnswers,
) {
  const valueByKey = new Map(importedTags.map((value) => [getNameKey(value), value]))
  const shown = new Map<string, string>()

  // The tags the page holds, by the name they are held under. Tags it does not hold are unknown here
  const heldNameByKey = new Map<string, string>()
  for (const [id, label] of tagLabelById) {
    if (id !== CREATE_TAG_VALUE && id !== SKIP_TAG_VALUE) heldNameByKey.set(getNameKey(label), label)
  }
  for (const [key, tag] of matchedTagByKey) heldNameByKey.set(key, tag.name)

  for (const name of rowTagNames) {
    const key = getNameKey(name)

    // Answers are held under one spelling for names differing only in capitals
    const value = valueByKey.get(key) ?? name
    const matched = matchedTagByKey.get(key)
    const answer = getImportNameAnswer(
      tagMappings[value] ?? '',
      Boolean(matched),
      tagCreateNames[value],
      CREATE_TAG_VALUE,
    )
    if (answer === SKIP_TAG_VALUE) continue

    let shownName = matched ? matched.name : value
    if (answer === CREATE_TAG_VALUE) {
      // The commit reuses a tag already held under the name, whatever its capitals, rather than
      // writing another, so the row carries that tag's spelling
      const written = (tagCreateNames[value] ?? value).trim() || value
      shownName = heldNameByKey.get(getNameKey(written)) ?? written
    } else if (answer) shownName = tagLabelById.get(answer) ?? name

    const shownKey = getNameKey(shownName)
    if (!shown.has(shownKey)) shown.set(shownKey, shownName)
  }

  return [...shown.values()]
}
