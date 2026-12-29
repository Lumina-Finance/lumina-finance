import type { CSSProperties } from 'react'
import { formatList } from '@/utils/formatList'
import type { AccountsOverview } from '@/api/accounts'
import type { Category } from '@/api/categories'
import { TRANSACTION_NOTES_MAX_LENGTH } from '@/api/transactions'
import type { DropdownOption } from '@/components/dropdown/Dropdown'
import { VALUE_ACCOUNT_REASON } from '@/utils/accountValue'
import { getImportBlockReason } from '@/utils/importableAccount'
import { IMPORT_WORDING, type FlowWording } from './utils/flowWording'
import type {
  ColumnMap,
  ColumnTarget,
  ColumnTargetGroup,
  ImportAmountDirection,
  ImportCategoryKind,
  ImportCategoryRename,
} from './types'
import type { ImportDateFormat } from './utils/valueParsers'
import type { ImportAmountFormat } from './utils/amountFormats'
import type { ImportDelimiter } from './utils/csv'

export const EMPTY_COLUMN_MAP: ColumnMap = {
  account_id: '',
  dt: '',
  category_id: '',
  amount: '',
  amount_out: '',
  amount_in: '',
  amount_direction: '',
  currency: '',
  merchant_id: '',
  notes: '',
  tag_ids: '',
  counterparty_account_id: '',
}

export const COLUMN_TARGETS: Array<{
  id: ColumnTarget
  label: string
  hint: string
  group: ColumnTargetGroup
}> = [
  {
    id: 'account_id',
    label: 'Account',
    hint: 'Resolved from the source account when the import contains one.',
    group: 'optional',
  },

  // Straight after the account it belongs beside, and before every target that scores on values
  // alone, since those would otherwise claim a column of account names first
  {
    id: 'counterparty_account_id',
    label: 'Counterparty account',
    hint: "Specifies which account a transfer's money went to, or came from, without writing a transaction into that account. Only transfer rows can use it, and a blank cell records the transfer as going outside this app.",
    group: 'optional',
  },
  { id: 'dt', label: 'Date', hint: 'Transaction date.', group: 'required' },
  {
    id: 'category_id',
    label: 'Category',
    hint: 'Resolved from imported category text. Rows without one go to Miscellaneous for money out, Other Income for money in, or Transfer when they name a transfer account.',
    group: 'optional',
  },

  // The three ways a file can carry the amount, one arrangement of which every import needs. The two
  // sides follow the single column they are an alternative to
  {
    id: 'amount',
    label: 'Amount',
    hint: 'One column carrying the whole transaction, negative for money out and positive for money in. Map this, or map the two sides below where they are written separately. An unsigned column belongs here too when a Direction column specifies whether each row is money in or money out.',
    group: 'amount',
  },
  {
    id: 'amount_out',
    label: 'Money out',
    hint: 'A column holding only the money leaving the account, written either unsigned or with a minus sign. A plus sign there is refused, since money coming in belongs in the Money in column. Map it beside Money in, or on its own where the import holds nothing but money going out.',
    group: 'amount',
  },
  {
    id: 'amount_in',
    label: 'Money in',
    hint: 'A column holding only the money coming into the account, written either unsigned or with a plus sign. A minus sign there is refused, since money going out belongs in the Money out column. Map it beside Money out, or on its own where the import holds nothing but money coming in.',
    group: 'amount',
  },

  // Declared after the three fields carrying money so those pick their columns first while the file
  // is being read. Where it sits in the dropdown is settled by its group instead, which is why it
  // has a separate one rather than sitting among the optional fields
  {
    id: 'amount_direction',
    label: 'Direction',
    hint: 'A column of words specifying whether each row is money in or money out, such as DEBIT and CREDIT. Map it beside an Amount column of unsigned amounts, then specify below the table what each word means. It holds two words, or one where the import only covers money moving one way.',
    group: 'direction',
  },
  {
    id: 'currency',
    label: 'Currency',
    hint: 'ISO currency code. Checked against the account each row is written to.',
    group: 'optional',
  },
  { id: 'merchant_id', label: 'Merchant', hint: 'Resolved from imported merchant text.', group: 'optional' },
  { id: 'notes', label: 'Notes', hint: 'Optional transaction notes.', group: 'optional' },
  { id: 'tag_ids', label: 'Tags', hint: 'Resolved from imported tag text.', group: 'optional' },
]

// What the mapping dropdown heads each group with, and the order the groups run in. The dropdown
// starts a new heading every time the group changes going down the list, so the targets have to
// arrive sorted by this or a group reached twice is headed twice
export const COLUMN_TARGET_GROUP_LABELS: Record<ColumnTargetGroup, string> = {
  required: 'Required fields',
  // Says the group is required and that one entry is enough to answer it, since it sits below a
  // group headed Required fields and would otherwise read as optional. It cannot repeat the Amount
  // label either, which is the first entry underneath it
  amount: 'Required, at least one of these',
  // Heads its one field rather than letting it sit among the optional ones, since it is optional
  // only in the sense that most files do not need it, and useless without the field above it
  direction: 'Optional, beside a single Amount column',
  optional: 'Optional fields',
}
export const COLUMN_TARGET_GROUP_RANKS: Record<ColumnTargetGroup, number> = {
  required: 0,
  amount: 1,
  direction: 2,
  optional: 3,
}

// Reported as missing where no field carrying the amount is mapped. It offers all three rather than
// the single column, since a two-sided file sent to a field called Amount imports every purchase as
// money coming in. The Direction column is left out, since it carries no money and mapping it
// answers nothing here. No comma in it, because two callers join the missing labels with one and a
// label carrying its own would read as two columns
export const MISSING_AMOUNT_COLUMN_LABEL = 'Amount (or Money out / Money in)'

// Said where a file is mapped as carrying its amount both ways at once, which states it twice with
// nothing to say which reading wins. Shown on the mapping step beside the dropdowns that caused it,
// as well as over the commit button, since the mapping step is where it can be answered
export const AMOUNT_ARRANGEMENT_CLASH_TITLE = 'Amount mapped twice'
export const AMOUNT_ARRANGEMENT_CLASH_ERROR =
  'This import is mapped with an Amount column and with a Money out or Money in column. Map one or the other: a single Amount column carrying its own sign, or the two sides in columns of their own.'

// Said where a file is mapped with a Direction column beside Money out or Money in, which specifies
// the direction twice over. A Direction column only means anything beside the single Amount column,
// since the two sides already carry their own direction
export const DIRECTION_ARRANGEMENT_CLASH_TITLE = 'Direction stated twice'
export const DIRECTION_ARRANGEMENT_CLASH_ERROR =
  'This import is mapped with a Direction column and with a Money out or Money in column. Money out and Money in already specify their own direction, so either map the Direction column beside a single Amount column, or set it to Do not import.'

// Shown above the panel where each word in the Direction column is given its meaning. It settles
// whose point of view the two answers take, which is the one thing the panel cannot show: a bank
// writes DEBIT and CREDIT from its own side, and the user is answering from theirs. That a
// recognised word arrives filled in is left to the glow on the row, which is how every other field
// the app filled in says so
export const DIRECTION_VALUES_TITLE = "What this import's direction words mean"
export const DIRECTION_VALUES_EXPLANATION =
  'Specify what each word in the Direction column means. Money out is money leaving your account, money in is money arriving in it.'

// How many different words a Direction column may hold. Two, because it separates money in from
// money out and does nothing else: a column naming more things than that is a category, a payment
// method or a description, and answering it value by value would become a second category step
export const MAX_DIRECTION_COLUMN_VALUES = 2

/**
 * Says a column mapped as the Direction holds more words than two directions need
 *
 * The count is given because it is what rules the column out, and there is no answer inside the app:
 * either this is not the column separating money in from money out, or the file has to be corrected
 * before it is uploaded
 */
export function getTooManyDirectionValuesError(count: number) {
  return `This column has ${count.toLocaleString()} different values. A Direction column holds at most ${MAX_DIRECTION_COLUMN_VALUES}, one for money out and one for money in.`
}

/**
 * Says which words in the Direction column have not been answered yet
 *
 * The words are spelled out because the panel shows them as the file writes them, and a message
 * saying only that something is unanswered leaves the user hunting for which
 */
export function getUnansweredDirectionValuesError(values: string[]) {
  const isOne = values.length === 1
  return `Specify what ${formatList(values)} ${isOne ? 'means' : 'mean'} in the Direction column above.`
}

/**
 * Says both words in the Direction column were given the same meaning
 *
 * Refused rather than imported, because the two answers cannot distinguish a file that really does
 * hold money moving one way only from one whose words were answered the wrong way round, and
 * importing the second silently commits a month of income as spending
 *
 * Both ways out are offered, because the one-directional file is real. It does not need this column
 * at all: mapping its Amount column as the single side it holds is the arrangement built for it.
 * Offering only the flip would have the user correct a right answer into a wrong one
 */
export function getDirectionValuesAgreeError(direction: 'out' | 'in') {
  const label = direction === 'out' ? 'Money out' : 'Money in'
  return `Both words in the Direction column are set to ${label}, so nothing in this import separates the two directions. If every row really is ${label.toLowerCase()}, map the Amount column as ${label} and set the Direction column to Do not import. Otherwise set one of the two words to the other direction.`
}

// The merchant an imported row is filed under when its file states no merchant, and the one a
// transfer row gets, since a transfer has no merchant of its own. Both ship with the app, and these have to stay
// in step with the backend's own names, the way the balance adjustment category name does
export const UNKNOWN_MERCHANT_NAME = 'Unknown'
export const SELF_MERCHANT_NAME = 'Myself'

// The two answers the merchant step offers beside the merchants themselves, kept distinct from any
// merchant id. Creating is what a value gets when nothing matches it, and skipping files that
// value's rows under the shared merchant a row stating no merchant gets
export const CREATE_MERCHANT_VALUE = '__create_merchant__'
export const SKIP_MERCHANT_VALUE = '__skip_merchant__'

// The two answers the tag step offers beside the tags themselves. Creating is what a value gets when
// nothing matches it, and skipping imports its rows without the tag
export const CREATE_TAG_VALUE = '__create_tag__'
export const SKIP_TAG_VALUE = '__skip_tag__'

// What one row may carry, matching what the API accepts. Checked here so an offending row is named
// against its row number in the preview rather than failing part-way through the upload. Notes are
// the exception: a row with notes over the limit is kept and its notes are cut
export const MAX_IMPORT_TAGS_PER_ROW = 32

// The longest names the API takes for what an import creates. A source app can hold longer ones,
// so each import refuses or leaves out an overlong name before upload, naming it
export const IMPORT_ACCOUNT_NAME_MAX_LENGTH = 256
export const IMPORT_CATEGORY_NAME_MAX_LENGTH = 256
export const IMPORT_TAG_NAME_MAX_LENGTH = 64
export const IMPORT_BUDGET_NAME_MAX_LENGTH = 256

/**
 * Longest value the journal import endpoint takes in each row field, mirroring the backend schema
 *
 * An export can still hold a longer value, from the source app's longer text fields or a
 * hand-edited file, and one such row would fail the whole import, so it is left out before upload
 * with the field named instead
 */
export const JOURNAL_ROW_FIELD_MAX_LENGTHS = {
  journalId: 64,
  amount: 64,
  description: 1024,
  category: 256,
  merchantName: 256,
} as const

// Distinct account, category, merchant or tag values one import may declare, matching what the API accepts across
// a whole run rather than per request, so splitting the batches differently cannot get past it
export const MAX_IMPORT_MAPPINGS = 1_000

/**
 * Says an import declares more distinct values for a column than one import may carry
 *
 * Counted across every staged file, since they are committed together as one import. The way out
 * depends on which case it is, so the wording covers both: stage fewer files, or split the one file
 * that carries them all
 */
export function getTooManyMappingsError(
  kind: 'account' | 'category' | 'merchant' | 'tag',
  count: number,
  wording: FlowWording = IMPORT_WORDING,
) {
  const plural = kind === 'category' ? 'categories' : `${kind}s`
  return `This ${wording.noun} can't be started: it has ${count.toLocaleString()} different ${plural}, and one ${wording.noun} carries up to ${MAX_IMPORT_MAPPINGS.toLocaleString()}. ${wording.verbCapital} fewer files at a time, or split the data into smaller ${wording.plural}.`
}

/**
 * Says a value queued as a new category carries a name the user already has, recording the other
 * direction, which the commit refuses because one name records one direction
 */
export function getCategoryDirectionClashError(source: string, existingName: string, existingKind: Category['kind']) {
  const kind = KIND_LABELS[existingKind]
  const article = existingKind === 'transfer' ? 'a' : 'an'
  return `${existingName} is already ${article} ${kind.toLowerCase()} category, so ${source} cannot be created with another type. Match it to ${existingName}, or set its type to ${kind}.`
}

/**
 * The name proposed for a new category whose own name an existing category holds for another kind,
 * marked with the app the import comes from so the two read apart wherever categories are listed
 */
export function getImportCategoryRenameProposal(name: string, appName: string) {
  return `${name} (${appName})`
}

// Marks a new category from a CSV file renamed because an existing one holds its name for another kind
export const CSV_CATEGORY_RENAME_APP_NAME = 'CSV'

/** Names the field holding the name a new category is created under in place of its own */
export function getImportCategoryRenameLabel(label: string) {
  return `Name for the new category from ${label}`
}

/** Says why a new category is proposed under another name than its own */
export function getImportCategoryRenameHelp(
  { heldBy, sourceName, kind }: ImportCategoryRename,
  wording: FlowWording = IMPORT_WORDING,
) {
  const article = (categoryKind: ImportCategoryKind) => (categoryKind === 'transfer' ? 'a' : 'an')
  const held = KIND_LABELS[heldBy.kind].toLowerCase()
  const wanted = KIND_LABELS[kind].toLowerCase()
  return `"${heldBy.name}" is already ${article(heldBy.kind)} ${held} category. If you'd still like to ${wording.verb} transactions categorized as "${sourceName}" as ${article(kind)} ${wanted} category, you have to rename it.`
}

export function getImportCategoryRenameRequiredError(label: string) {
  return `Enter a name for the new category from ${label}.`
}

// The commit folds two new categories of one name, capitals aside, into one, which can hold only one kind
export function getCategoryCreateClashError(firstLabel: string, secondLabel: string) {
  return `${formatList([firstLabel, secondLabel])} would be created as one category, so they need the same type.`
}

// A provider import writes the user's own records, so it links to no group account or category,
// whatever the export held
export function getImportGroupCategoryError(label: string, wording: FlowWording = IMPORT_WORDING) {
  return `Match ${label} to one of your own categories or a built-in one. ${wording.nounCapital}s don't use group categories.`
}

export function getImportGroupAccountError(label: string, wording: FlowWording = IMPORT_WORDING) {
  return `Link ${label} to one of your own accounts or a new one. ${wording.nounCapital}s don't write to group accounts.`
}

// The CSV and Firefly III imports name a new account after the source, so a name too long for one is
// refused before saving rather than by the server
// The name is cut to 40 characters, since a refused one can run to hundreds. The file is named where
// the import reads one file per account
export function getImportAccountNameTooLongError(
  label: string,
  { length, fileName }: { length: number; fileName?: string },
) {
  const characters = [...label]
  const shown = characters.length > 40 ? `${characters.slice(0, 40).join('')}…` : label
  const where = fileName ? ` in "${fileName}"` : ''
  return `A new account can't be created for "${shown}"${where}: its name has ${length} characters, and an account name holds at most ${IMPORT_ACCOUNT_NAME_MAX_LENGTH}. Map it to an existing account instead.`
}

/** Says which account source still needs a mapping */
export function getImportAccountMappingError(name: string) {
  return `Choose an account for ${name}.`
}

/** Says which category source still needs a mapping */
export function getImportCategoryMappingError(name: string) {
  return `Choose a category for ${name}.`
}

/** Says which new account still needs a type */
export function getImportAccountTypeRequiredError(name: string) {
  return `Choose a type for the new account ${name}.`
}

/** Says which new account still needs a currency */
export function getImportAccountCurrencyRequiredError(name: string) {
  return `Choose a currency for the new account ${name}.`
}

/** Says which new account has an unsupported type */
export function getImportAccountTypeUnsupportedError(name: string) {
  return `Choose an account type this app supports for the new account ${name}.`
}

/**
 * Says which source maps to an account no import can write rows to, and why
 *
 * Archiving is named first, since an archived account is refused whatever access the user has
 */
export function getImportReadOnlyAccountMappingError(
  name: string,
  account: Pick<AccountsOverview, 'account_type' | 'can_write' | 'is_archived' | 'read_only_reason'>,
) {
  if (account.is_archived) return `Choose an account for ${name} that is not archived.`
  return getImportBlockReason(account) === VALUE_ACCOUNT_REASON
    ? `Choose an account for ${name} that isn't a property or vehicle.`
    : `Choose an account for ${name} that you can write to.`
}

/** Says which new category still needs a type */
export function getImportCategoryTypeRequiredError(name: string) {
  return `Choose a type for the new category ${name}.`
}

/** Says that an import file or export contains no uploadable rows */
export function getImportNoRowsError(subject: 'import' | 'file' | 'export', wording: FlowWording = IMPORT_WORDING) {
  return subject === 'import'
    ? `This ${wording.noun} has no transaction rows.`
    : `This ${subject} has no transaction rows to ${wording.verb}.`
}

/** Heads the fields limiting a CSV import to a range of dates */
export const IMPORT_DATE_RANGE_TITLE = 'Dates to import'
export const IMPORT_DATE_RANGE_START_LABEL = 'Start date'
export const IMPORT_DATE_RANGE_END_LABEL = 'End date'

/** Offers to fill the start date with the day after the latest transaction, kept short for the line above the date */
export const IMPORT_LATEST_START_LABEL = 'Latest recorded transaction'

/** The name of the icon button that empties a date, read to assistive technology as "Clear start date" */
export const IMPORT_DATE_RANGE_CLEAR_LABEL = 'Clear'

/** Said under the start date while it falls after the end date */
export const IMPORT_DATE_RANGE_CROSSED_FIELD_ERROR = 'Must be on or before the end date'

/** Said beside Commit import while the start date falls after the end date */
export const IMPORT_DATE_RANGE_CROSSED_ERROR = 'Choose a start date on or before the end date.'

/** Said under a date only partly typed, since it limits nothing until it is whole */
export const IMPORT_DATE_RANGE_INCOMPLETE_FIELD_ERROR = 'Enter the whole date, or clear it'

/** Said beside Commit import while either date is only partly typed */
export const IMPORT_DATE_RANGE_INCOMPLETE_ERROR = "Finish the chosen dates, or clear any you don't need."

/** Said beside Commit import while either date is outside the window every date the app takes must sit in */
export const IMPORT_DATE_RANGE_WINDOW_ERROR =
  'Please choose dates from Jan 1, 1900 to ten years from today, or clear them.'

/** Said where a file has rows, but none of them is dated within the chosen dates */
export const IMPORT_NO_ROWS_IN_DATE_RANGE_ERROR = 'No rows in this import fall within the chosen dates.'

/** Heads the note on how many rows the chosen dates leave out */
export const ROWS_OUTSIDE_DATE_RANGE_TITLE = 'Rows outside the chosen dates'

/**
 * Says how many rows the chosen dates leave out, and that they won't be imported, or once the
 * import has finished, that they weren't
 */
export function getRowsOutsideDateRangeExplanation(count: number, isFinished: boolean) {
  if (count === 1) {
    return isFinished
      ? "1 row was dated outside the chosen dates, so it wasn't imported."
      : "1 row is dated outside the chosen dates, so it won't be imported."
  }
  const rows = count.toLocaleString()
  return isFinished
    ? `${rows} rows were dated outside the chosen dates, so they weren't imported.`
    : `${rows} rows are dated outside the chosen dates, so they won't be imported.`
}

/**
 * Names the rows the chosen dates left out, as one part of a finished import's summary, with the
 * count written ungrouped like the summary's other counts
 */
export function getRowsOutsideDateRangeSummaryPart(count: number) {
  return `${count} outside the chosen dates`
}

/** Shown in place of the transaction estimate while how many rows the chosen dates leave out is unknown */
export const UNKNOWN_IMPORT_FIGURE = '—'

/**
 * Says a row's merchant name is longer than the importer takes
 */
export function getImportMerchantTooLongReason(length: number, wording: FlowWording = IMPORT_WORDING) {
  return `The merchant name is ${length.toLocaleString()} characters, and the ${wording.agent} takes up to ${JOURNAL_ROW_FIELD_MAX_LENGTHS.merchantName}`
}

/**
 * Names the notes cut to the limit, said under a finished import's summary in the warning colour, since the
 * summary's green says all is well while text was lost. The count is written ungrouped like the summary's own
 */
export function getNotesCutWarning(count: number) {
  return `${count} note${count === 1 ? '' : 's'} cut to ${TRANSACTION_NOTES_MAX_LENGTH} characters`
}

/**
 * Says why a row is listed as worth a look before the import: how long its note is, and that the import keeps the
 * first characters and drops the rest
 */
export function getRowNoteCutReason(length: number, wording: FlowWording = IMPORT_WORDING) {
  return `The note is ${length.toLocaleString()} characters, so the ${wording.noun} keeps only its first ${TRANSACTION_NOTES_MAX_LENGTH} characters`
}

/**
 * How every import's preview lists the rows it keeps but warns about, such as those whose note is cut: a warning-tone
 * table titled by how many there are, with the reason under a Note heading
 */
export const ROWS_WORTH_A_LOOK_TABLE = {
  tone: 'warning',
  toggleLabel: 'rows worth a look',
  reasonHeader: 'Note',
} as const

export function getRowsWorthALookTitle(count: number) {
  return `${count} row${count === 1 ? '' : 's'} worth a look`
}

/** The line every import's expectations card gives for a note over the limit. The import cuts it and keeps the row */
export const NOTES_CUT_EXPECTATION = {
  source: `A note over ${TRANSACTION_NOTES_MAX_LENGTH} characters`,
  lumina: `Kept, cut to its first ${TRANSACTION_NOTES_MAX_LENGTH} characters. The preview lists these rows`,
}

/**
 * Says a row names a tag longer than a tag can be, quoting only the start of the name so a very long
 * one cannot fill the page
 */
export function getRowTagTooLongReason(tagName: string) {
  return `The tag "${[...tagName].slice(0, 28).join('')}…" is longer than ${IMPORT_TAG_NAME_MAX_LENGTH} characters.`
}

/**
 * Says a row names more tags than one transaction may carry
 */
export function getRowTooManyTagsReason(count: number) {
  return `There are ${count} tags, and a transaction carries up to ${MAX_IMPORT_TAGS_PER_ROW}.`
}

// Shown in the column mapping step where any row states no merchant, which is every row when no
// column is mapped as the Merchant and only the blank ones where a column is. It asks for nothing:
// every transaction carries a merchant, so those rows are filed under one that ships with the app,
// and this says so before the import runs rather than leaving it to be noticed in the preview
export const ROWS_WITH_NO_MERCHANT_TITLE = 'Rows with no merchant'

/**
 * Says what will happen to the rows stating no merchant, with them counted
 *
 * The merchant they get is not named, because which one a row gets depends on its category: a
 * transfer has no merchant of its own and takes the one the app puts on its own transfers, while
 * everything else takes the one meaning the merchant is not known.
 *
 * Mapping a column is offered only where none is mapped, since that is the better answer when the
 * file does hold the merchant under a heading the guesser did not recognise. Where one is mapped
 * there is nothing to map, and the rows are the ones whose cell was left blank
 */
export function getRowsWithNoMerchantExplanation(rowCount: number, isMerchantColumnMapped: boolean) {
  const isOne = rowCount === 1
  const subject = isMerchantColumnMapped
    ? `${isOne ? '1 row leaves' : `${rowCount.toLocaleString()} rows leave`} the merchant column blank`
    : `${isOne ? '1 row states' : `${rowCount.toLocaleString()} rows state`} no merchant`
  const filed = `every transaction carries a merchant, so ${isOne ? 'it will be' : 'they will be'} filed under a merchant that ships with the app`

  return isMerchantColumnMapped
    ? `${subject}, and ${filed}.`
    : `${subject}, and ${filed}. Map the column holding the merchant above if the import has one.`
}

// Shown over the upload control while the currency list is not in hand. Reading a file uses it to
// tell a cell holding a currency from a header word shaped like one, and that decision is kept on
// the staged file, so a file read without the list stays wrongly read once it arrives
export const CURRENCIES_LOADING_UPLOAD_BLOCK = 'Loading currencies...'
export const CURRENCIES_FAILED_UPLOAD_BLOCK =
  'Currencies could not be loaded, and a file cannot be read without them. Reload the page to try again.'

// Shown over the CSV upload control while the saved import settings are loading. A file is matched
// against them once, as it is read, so one read before they arrive would open with detection's
// settings where saved ones exist
export const IMPORT_LAYOUTS_LOADING_UPLOAD_BLOCK = 'Loading your saved import settings…'

// How many entries the skipped table lists before summarizing the remainder, shared by every table
// built on it: refused rows in every import flow, and the Firefly III and Actual Budget budgets it cannot bring in
export const SKIPPED_TABLE_VISIBLE_LIMIT = 20

// Most characters of a file's own cell the skipped table writes out. A refused row can hold a cell of
// any length, such as a tag name of 100,000 characters, which would otherwise be written whole
export const SKIPPED_TABLE_CELL_DISPLAY_LIMIT = 200

// How many compiled transactions the preview shows. Read by the builder that stops at it and by the
// step description that states it, so the two cannot disagree about what is on screen
export const IMPORT_SAMPLE_PREVIEW_LIMIT = 5

// The seeded system category rows with no category that take money out are matched to, since a
// transaction here always carries a category
export const IMPORT_MISCELLANEOUS_CATEGORY_NAME = 'Miscellaneous'

// The seeded system category rows with no category that bring money in are matched to, in every
// import. They are listed apart, because Miscellaneous is an expense category and would count the
// money as spending
export const IMPORT_OTHER_INCOME_CATEGORY_NAME = 'Other Income'

// The seeded system category a transfer with no category of its own is matched to, in every import
export const IMPORT_TRANSFER_CATEGORY_NAME = 'Transfer'

// The category source of a CSV row with no category that names a transfer account. It is listed
// apart from (no category), because Miscellaneous is an expense category and can't hold a transfer
export const IMPORT_NO_CATEGORY_TRANSFER_SOURCE = '(transfer, no category)'

// Why one row cannot be converted, listed against that row in the preview step. They read as one
// family: what is wrong with this row, then what to do about it where there is a choice about that.
// Each speaks of the row itself, since the entry carries the row number and the row's own cells, and
// each speaks of a cell rather than a source, which is the word the mapping step uses for the values
// a column holds. A blank cell is told apart from an unreadable one, because filling it in and
// correcting what it says are different jobs. A date another format reads stops the whole column
// instead, so the unreadable date reason never sends the user to change the format
export const ROW_ACCOUNT_BLANK_REASON = 'The account cell is blank.'
export const ROW_DATE_BLANK_REASON = 'The date cell is blank.'
export const ROW_DATE_UNREADABLE_REASON = 'The date is not a real date in the format chosen above.'

// Said of a row in any source whose date is a real one outside the window every date must sit in,
// which the server would refuse the whole import for
export const ROW_DATE_OUTSIDE_WINDOW_REASON = 'The date is before 1 January 1900 or more than ten years from today.'
export const ROW_AMOUNT_BLANK_REASON = 'The amount cell is blank.'
export const ROW_AMOUNT_UNREADABLE_REASON = 'The amount is not a number.'
export const ROW_AMOUNT_TOO_LARGE_REASON = 'The amount is larger than this app can store.'

// Shared by both import previews so the same category decision receives the same guidance
export const DEBT_PAYMENT_IMPORT_NOTE =
  'Make sure this payment is really an expense. Repayments of a credit card, line of credit or HELOC belong in Credit Card Payment. Debt Payment can remain selected for a loan or mortgage payment.'

// The five ways a row cannot be read from the columns holding money out and money in. The first
// needs both mapped to happen at all, since one side alone leaves the other empty. The next two each
// send the user to map the column holding the other direction, which is the fix whichever way the
// file leaves the unstated side
export const ROW_AMOUNT_BOTH_SIDES_REASON =
  'Both a money out and a money in amount are filled in, so the direction is unclear.'
export const ROW_AMOUNT_NO_SIDE_REASON =
  'Every amount column mapped is blank. If the other direction is held in a column of its own, map that column too.'
// Told apart from the reason above because the row is not empty and the table shows the user the
// zero it holds, so being told it states nothing would contradict what is in front of them
export const ROW_AMOUNT_SIDE_STATES_ZERO_REASON =
  "The one amount column mapped states zero, which counts as the direction that column doesn't hold. If that direction is held in a separate column, map that column too."

// The last two are a sign the column cannot mean. Both fixes are offered because either one can be
// what happened: the sign was written where the column already states the direction, or the value
// belongs in the column for the other direction and this row did not use it. They are separate
// constants rather than one, since the reason is looked up by problem alone and a single sentence
// could not say which of the two columns it meant
export const ROW_AMOUNT_OUT_SIDE_PLUS_REASON =
  'The money out column carries a plus sign. Write it unsigned or with a minus sign, or move it to the money in column where it is money arriving.'
export const ROW_AMOUNT_IN_SIDE_MINUS_REASON =
  'The money in column carries a minus sign. Write it unsigned or with a plus sign, or move it to the money out column where it is money leaving.'

// The two ways a row cannot be read from a file carrying its direction in a column of words. Neither
// can be answered in the app, since one is a cell nobody filled in and the other is two cells of the
// same row contradicting each other, so both send the user to the file
export const ROW_DIRECTION_BLANK_REASON =
  "The direction cell is blank, so it isn't clear whether the money is coming in or going out."
export const ROW_DIRECTION_SIGN_DISAGREES_REASON =
  "The amount's sign contradicts the direction column. Write the amount unsigned, or give it the sign matching its direction."

/**
 * Says an amount carries decimal places its currency does not have
 *
 * How many are allowed is the currency's answer rather than the importer's, so the message states
 * it. The selected separators are included because an amount such as 1.234 can be either a decimal
 * value or a grouped whole value
 */
export function getRowAmountTooPreciseReason(currency: string, amountFormat?: ImportAmountFormat | null) {
  const decimal = amountFormat?.decimalSeparator === ',' ? 'comma' : 'period'
  const grouping = getImportGroupingDescription(amountFormat?.groupingSeparator ?? ',')
  return `The amount has more decimal places than ${currency} has. The selected format uses a ${decimal} for decimals and ${grouping}.`
}

/** Describes how an amount format separates groups of thousands */
function getImportGroupingDescription(grouping: ImportAmountFormat['groupingSeparator']) {
  if (grouping === 'none') return 'no separator between thousands'
  if (grouping === 'space') return 'spaces between thousands'
  if (grouping === '.') return 'periods between thousands'
  if (grouping === ',') return 'commas between thousands'
  return 'apostrophes between thousands'
}
// The two ways the counterparty column contradicts the rest of the row. Both open with what this row
// states rather than with the rule it breaks, since a rule leaves the user working out which of
// their cells it was about
export const ROW_COUNTERPARTY_NOT_A_TRANSFER_REASON =
  "A counterparty account is filled in, but the category isn't a transfer category. Only a transfer records where the money went, so clear that cell or change the category."
export const ROW_COUNTERPARTY_IS_OWN_ACCOUNT_REASON =
  'The counterparty is the same account the money is written to, so the transfer would go nowhere. That cell holds the account on the other side of the transfer.'

/**
 * Says a row states a currency code this app does not keep accounts in
 *
 * Kept apart from the mismatch reason, which offers moving the row to an account in its currency, a
 * fix no account can give for a code the app does not support
 */
export function getRowCurrencyUnsupportedReason(rowCurrency: string) {
  return `The amount is in ${rowCurrency}, which isn't a currency this app supports. Correct the code, or set the Currency column to Do not import to bring every row in as its account's currency.`
}

/**
 * Says a row states a currency its account is not kept in
 *
 * Both codes are given because the fix is a choice between them: either the row belongs in a
 * different account, or the column mapped as the currency is not what it looked like
 */
export function getRowCurrencyMismatchReason(rowCurrency: string, accountCurrency: string) {
  return `The amount is in ${rowCurrency}, but the account it goes to is kept in ${accountCurrency}. Amounts are stored in the account's currency and are not converted, so write these rows to a ${rowCurrency} account, or set the Currency column to Do not import to bring them in as ${accountCurrency}.`
}
/**
 * Says a row is money going the way its category does not usually record
 *
 * Written per kind rather than as one sentence, so it can state what the row is and what it is filed
 * under. One sentence covering both had to describe the relation between them instead, and a
 * category kind is a classification rather than a direction, so an amount cannot move against it
 *
 * It states what the row is, then the ordinary thing that looks like this, then that it is taken, in
 * that order, because a refund inside an expense category is exactly what this fires on and reading
 * it as a fault the user introduced would be wrong. That the row is taken is stated here rather than
 * in the heading above the table, which offers a look and cannot also carry it
 *
 * Worth saying at all because the app then counts the row two ways: cash flow reads the sign while
 * the category total reads the kind
 *
 * This is the one place the direction rule between an amount and a category kind is stated, since it
 * sits with the rows it is about. The note above the column mapping table covers the arrangements
 * and the sign rule and leaves this to it
 */
export function getRowSignDisagreesWithCategoryReason(kind: 'expense' | 'income') {
  return kind === 'expense'
    ? 'Money coming in, filed under an expense category. That is what a refund looks like, so each imports as it stands.'
    : 'Money going out, filed under an income category. That is what returning money you were paid looks like, so each imports as it stands.'
}

// Shown once for the whole file where every amount reads as money coming in, which is either a file
// of nothing but income or one being read backwards. It cannot tell those apart, so it says what the
// rows come to and lists what to check, rather than asserting which of the two this is
export const NO_OUTFLOWS_WARNING =
  'Every row in this import reads as money coming in. If that is right, there is nothing to do. If it is not, check three things: that the money going out is mapped to the column actually holding it, that a file using one Amount column writes its money out with a minus sign, and that a file using a Direction column has its words set the way round the file means them.'

// Shown where a source rows are written to matches an account the user has archived, which is the
// one account that source is not offered. The matched account names follow it
export const ARCHIVED_ACCOUNT_MATCH_EXPLANATION =
  'An archived account takes no new transactions, so it is not offered as a choice here. Unarchive one of these to import rows into it, which means leaving this import and uploading your files again:'

// Shown once any source on either table is answered create, since nothing else in the flow says
// what an account made this way is and is not given
export const CREATED_ACCOUNT_TITLE = 'New accounts'
export const CREATED_ACCOUNT_EXPLANATION =
  'These will be created as new accounts, each starting with no opening balance and no credit limit:'
// A balance adjustment rather than a field, because an account that already exists has no starting
// balance to set. Left to the user to want one rather than told to enter one, since a Firefly
// export carries its own opening balances and the import writes those as balance adjustments
// already
export const CREATED_ACCOUNT_BALANCE_NOTE =
  'To give one an opening balance, add a balance adjustment transaction in that account'
// The edit button this describes is the pencil on the account's own card, which is the only place a
// credit limit can be set once the account exists
export const CREATED_ACCOUNT_CREDIT_LIMIT_NOTE =
  'To set a credit limit, open the account from Accounts and use the edit button on its card'

// Shown in place of a mapping step whose list could not be fetched at all, since answering one
// against nothing maps every value to a new record and duplicates what the user already has
export const ACCOUNTS_LOAD_FAILURE_TITLE = 'Your accounts could not be loaded'
export const ACCOUNTS_LOAD_FAILURE_EXPLANATION =
  'Without them every source here would have to become a new account, which would duplicate accounts you already have.'
export const CATEGORIES_LOAD_FAILURE_TITLE = 'Your categories could not be loaded'
export function getCategoriesLoadFailureExplanation(wording: FlowWording = IMPORT_WORDING) {
  return `Without them every category in this ${wording.noun} would have to become a new one, which would duplicate categories you already have.`
}

// Shown when the page could not ask which of the file's merchant names already have a merchant.
// Every name would then read as one about to be created, which is what the step exists to stop.
// The panel is one paragraph, the reason it failed first and then this, saying what the failure
// means. Importing without the check sends no answer for a merchant. The commit then reuses a
// merchant held under the name in any capitals and creates one where none matches
export const MERCHANT_MATCHES_LOAD_FAILURE_TITLE = 'Your merchants could not be checked'

// The reason when the server refuses the names the check sent. A file with over a thousand
// different merchants never reaches it, since the step shows a notice and sends nothing
export const MERCHANT_MATCHES_REFUSED_REASON = "The merchant names couldn't be sent."
export const MERCHANT_MATCHES_LOAD_FAILURE_EXPLANATION =
  "You can't see which merchants are new or change them until the check works. If you import now, each row you haven't answered goes under the merchant you already have with that name, or a new merchant if there isn't one."

// Shown when the page could not ask which of the file's tag names already have a tag
export const TAG_MATCHES_LOAD_FAILURE_TITLE = 'Your tags could not be checked'
export function getTagMatchesLoadFailureExplanation(wording: FlowWording = IMPORT_WORDING) {
  return `Without that check every tag in this ${wording.noun} reads as a new one here. ${wording.gerundCapital} still files a row under the tag you already have with the same name, and creates a tag only where you have none.`
}

/** Heads the note listing the import rules that changed rows */
export const IMPORT_RULES_NOTICE_TITLE = 'Import rules'

/** Ties a count to its noun, so a phone cannot wrap a line between them */
const NO_BREAK_SPACE = ' '

/** Says how many rows one import rule changed */
export function getImportRuleChangeLine(ruleName: string, rowCount: number) {
  return `The rule "${ruleName}" changed ${rowCount.toLocaleString()}${NO_BREAK_SPACE}${rowCount === 1 ? 'row' : 'rows'}.`
}

/**
 * Says which merchant names the import rules cover, so the merchant step explains why they are not listed
 *
 * A single name is spelled out with the rules that set its merchant. Several are counted, since a
 * file of many names would otherwise fill the step with its own list
 *
 * With no name left to match, the step shows "No merchants to match" in place of its list. That
 * message already names the rules as the reason, so no line is added beneath
 *
 * @param covered - Each covered name with the rules that choose its merchant
 * @param listedCount - How many names the step still lists
 */
export function getRuleCoveredMerchantsLine(covered: { name: string; ruleNames: string[] }[], listedCount: number) {
  if (covered.length === 0 || listedCount === 0) return null

  if (covered.length === 1) {
    const [{ name, ruleNames }] = covered
    const rules = formatList(ruleNames.map((rule) => `"${rule}"`))
    return `The merchant name "${name}" isn't listed: the ${ruleNames.length === 1 ? 'rule' : 'rules'} ${rules} ${ruleNames.length === 1 ? 'sets' : 'set'} the merchant of its rows.`
  }

  return `${covered.length.toLocaleString()}${NO_BREAK_SPACE}merchant names aren't listed: import rules set the merchant of their rows.`
}

/** What the merchant step says while the import rules set the merchant of every row that names one */
export const RULE_COVERED_MERCHANTS_EMPTY = {
  title: 'No merchants to match',
  description: 'Import rules set the merchant of every row that names one.',
}

// Shown while the rules are asked what they give the rows, and after they could not be. The import
// waits for the answer, since it decides which merchants the page asks about and what each row is filed under
export const IMPORT_RULES_LOADING_LABEL = 'Checking your import rules…'
export const IMPORT_RULES_LOAD_FAILURE_TITLE = 'Your import rules could not be checked'
export const IMPORT_RULES_REFUSED_REASON = "The rows couldn't be sent."
export const IMPORT_RULES_CHANGED_REASON =
  'One of your rules, or a merchant, category or tag it uses, changed during the check.'
export const IMPORT_RULES_LOAD_FAILURE_EXPLANATION =
  "Your rules decide each row's merchant, category and tags, so the import can't go on until they are checked."

/** Said beside Commit import when the rules could not be checked, since nothing is saved unchecked */
export const IMPORT_RULES_CHECK_FAILED_MESSAGE = `Couldn't check your import rules. Please${NO_BREAK_SPACE}try${NO_BREAK_SPACE}again.`

// Shown when a mapping was answered with an account that has since been deleted. The answer is
// dropped rather than sent, and nothing fills the row back in, so the user is told why a source
// they already dealt with is asking again
export const CLEARED_ACCOUNT_SOURCES_TITLE = 'Answers cleared'
// The answers a row can be given differ between the two tables, and one notice covers both, so it
// asks for an answer rather than listing which ones are on offer
export const CLEARED_ACCOUNT_SOURCES_EXPLANATION =
  'An account these sources were matched to no longer exists, so their answers were cleared. Answer each one again:'
export const CLEARED_CATEGORY_SOURCES_TITLE = 'Answers cleared'
export const CLEARED_CATEGORY_SOURCES_EXPLANATION =
  'A category these values were matched to no longer exists, so their answers were cleared. Choose a category for each one, or queue a new one for it:'

// Opens the transfers card on a provider import's Category matching step, which then says how that
// import files its own transfers and debt payments
export const TRANSFERS_AND_DEBT_PAYMENTS_TITLE = 'Transfers and debt payments'
export const TRANSFERS_EXPLANATION =
  'Money you move between your own accounts is a transfer, so it counts as neither spending nor income, and budgets leave it out. Paying your credit card works this way, since the purchases already counted when you made them.'

// Shown in place of the whole import page when the address points at an account no import can be
// written to. The button offering the import is disabled in those states, so this is reached by a
// typed or shared address, or by an account whose state changed after the address was made
// The account is only ever missing from the list, archived or read-only, and the list leaves out both
// an account that has gone and one belonging to someone else, so the wording covers being unable to
// import into it rather than claiming to know which of those it is
export const IMPORT_NOT_PERMITTED_TITLE = 'This action is not permitted'
export const IMPORT_NOT_PERMITTED_EXPLANATION =
  'Transactions can only be imported into an available, unarchived account. This one is archived or not an account you can import into.'

// Shown in place of the whole page where the accounts list cannot say whether this account takes an
// import. The mapping step's own failure text is about mapping sources onto a list, which is a
// question this page never reaches
export const IMPORT_SCOPE_FAILURE_TITLE = 'Your accounts could not be loaded'
export const IMPORT_SCOPE_FAILURE_EXPLANATION =
  'Without them this import cannot tell whether it may write to the account it was started from.'

// Shown above the column mapping table, under the note about amounts, because what currency an
// amount lands in is the other half of how a number is read and the Currency column is mapped here.
// It speaks of the account each source is mapped to, which is the step after this one, since that is
// where the answer comes from even though the question arises while the columns are being chosen
export const CURRENCY_HANDLING_TITLE = 'How currencies are read'
export const CURRENCY_HANDLING_NOTE =
  'Imported amounts use the format selected below. Each one is assigned the currency of the account its row is mapped to, or the currency shown against a new account, which is taken from the import where it states one and can be changed on any row.'

/**
 * Says what a scoped import does with the currency of the account it writes to
 *
 * Replaces the ordinary currency note, which speaks of the account each source is mapped to and of
 * changing a currency on a row, neither of which a scoped import has. A row stating another currency
 * is left out and listed, as every row the import can't bring in is
 */
export function getFixedAccountCurrencyNote(accountName: string, currency: string) {
  return `Imported amounts use the format selected below. Every row will be assigned ${currency}, the currency ${accountName} is kept in, and a row stating a different currency is left out and listed unless its currency column is set to Do not import.`
}

// The file cannot be checked for covering more than one account, since the column that would say so
// is not offered here, so the notice says what the import will do and offers the way out. The
// currency is named alongside it because a file the account's currency refuses is the other reason
// to leave, and both are answered by the same page
export const FIXED_ACCOUNT_WARNING_TITLE = 'One account only'
export const FIXED_ACCOUNT_WARNING_LINK_LABEL = 'Open the full import page'

/**
 * Says what a scoped import will do with a file it is the wrong page for
 *
 * Shown before a file is staged as well as after, so it speaks of the import rather than of a file
 * on screen, and it is the one place the step says which account the rows are going to
 */
export function getFixedAccountWarning(accountName: string) {
  return `Every transaction imported here will be written to ${accountName}. A file covering more than one account, or holding amounts in a currency this account is not kept in, has to go through the full import page.`
}

// Shown over the accounts that appear only as a counterparty, which the import writes nothing to
export const COUNTERPARTY_ONLY_TABLE_TITLE = 'Counterparty accounts'
export const COUNTERPARTY_ONLY_EXPLANATION =
  'These only ever appeared as the other side of a transfer. Matching one records where the money came from or went to without writing a transaction into that account, which is why an archived account can be chosen here and stays archived. Choose Outside this app to record the transfer without linking another account. To bring a name in as an account of your own, choose Create new account in its Existing account column.'

// Date-order presets are named by their shape rather than a standard because year-first accepts
// slashes and unpadded parts, while the separate ISO preset requires padded dates. Keyed by format
// rather than listed, so every format is guaranteed a label and the picker takes its order from
// IMPORT_DATE_FORMATS instead of repeating it here
export const IMPORT_DATE_FORMAT_LABELS: Record<ImportDateFormat, { label: string; example: string }> = {
  yearFirst: { label: 'Year first', example: '2026-04-30' },
  dayFirst: { label: 'Day first', example: '30/04/2026' },
  monthFirst: { label: 'Month first', example: '04/30/2026' },
  written: { label: 'Written', example: 'April 30, 2026' },
  iso: { label: 'ISO date/time', example: '2026-04-30T12:00:00Z' },
}

// Keyed by separator so each has a label, with the order taken from IMPORT_DELIMITERS
export const IMPORT_DELIMITER_LABELS: Record<ImportDelimiter, string> = {
  ',': 'Comma',
  ';': 'Semicolon',
}

export const KIND_LABELS: Record<Category['kind'], string> = {
  expense: 'Expense',
  income: 'Income',
  transfer: 'Transfer',
}

// Kind decides which group a category falls under in the import dropdowns, and an explicit rank
// fixes that group order rather than leaving it to the browser's language rules, which can differ
// between a user's devices. The ranks run alphabetically, matching what the dropdown showed before,
// so a kind added later has to be placed here for the order to stay alphabetical
export const KIND_RANKS: Record<Category['kind'], number> = {
  expense: 0,
  income: 1,
  transfer: 2,
}

export const DEFAULT_CATEGORY_ICON = '🏷️'
export const CREATE_ACCOUNT_VALUE = '__create_account__'
export const CREATE_CATEGORY_VALUE = '__create_category__'

// The answer for a category value whose rows wait for review without one, offered to a person who applies
// their import rules themselves
export const LEAVE_FOR_REVIEW_VALUE = '__leave_category_for_review__'

// What the batch bar's institution control holds before anything is chosen. The institution list
// already spends the empty string on "None", which is a real answer meaning the account belongs to
// no institution, so nothing chosen needs a value of its own. Absent from the options list, which
// is what leaves the control showing its placeholder rather than the first option's label
export const UNSET_BATCH_INSTITUTION = '__unset_institution__'
// The two answers a word in a Direction column can be given, worded from the account's point of view
// rather than as debit and credit, which are the bookkeeping terms the file itself may or may not use
export const IMPORT_DIRECTION_OPTIONS: Array<{ value: ImportAmountDirection; label: string }> = [
  { value: 'out', label: 'Money out' },
  { value: 'in', label: 'Money in' },
]

export const IMPORT_CATEGORY_KIND_OPTIONS: Array<{ value: ImportCategoryKind; label: string }> = [
  { value: 'expense', label: 'Expense' },
  { value: 'income', label: 'Income' },
  { value: 'transfer', label: 'Transfer' },
]

export const ACCOUNT_KIND_LABELS: Record<AccountsOverview['account_kind'], string> = {
  asset: 'Assets',
  revolving: 'Revolving credit',
  amortizing: 'Amortizing debt',
}

// Kind decides which group an account falls under, and the dropdown heads a group every time the
// group changes going down the list, so accounts have to arrive gathered by kind or a kind reached
// twice is headed twice. The order is the one the account type list already uses
export const ACCOUNT_KIND_RANKS: Record<AccountsOverview['account_kind'], number> = {
  asset: 0,
  revolving: 1,
  amortizing: 2,
}

export const ACCOUNT_TYPE_OPTIONS: DropdownOption[] = [
  { value: 'checking', label: 'Checking', group: 'Assets' },
  { value: 'savings', label: 'Savings', group: 'Assets' },
  { value: 'term_deposit', label: 'Term deposit', group: 'Assets' },
  { value: 'cash', label: 'Cash', group: 'Assets' },
  { value: 'investment', label: 'Investment', group: 'Assets' },
  { value: 'credit_card', label: 'Credit card', group: 'Revolving credit' },
  { value: 'line_of_credit', label: 'Line of credit', group: 'Revolving credit' },
  { value: 'heloc', label: 'HELOC', group: 'Revolving credit' },
  { value: 'loan', label: 'Loan', group: 'Amortizing debt' },
  { value: 'mortgage', label: 'Mortgage', group: 'Amortizing debt' },
]

export const IMPORT_INSET_STYLE: CSSProperties = {
  background: 'var(--app-import-panel)',
}

// The shade of a table row the import leaves out, which stays listed so it can be brought back
export const IMPORT_EXCLUDED_ROW_BACKGROUND = 'color-mix(in srgb, var(--app-bg) 88%, var(--app-text) 12%)'

// Faint text on that shade, which is drawn in the muted colour since the faint one falls under the contrast text
// needs there
export const IMPORT_EXCLUDED_ROW_FAINT_TEXT = 'var(--app-text-muted)'

// Where the page lays its steps out beside the setup panel rather than under it, which is Tailwind's
// xl breakpoint the page already switches on. Hovering the collapsed panel open is offered only here
export const IMPORT_SIDE_BY_SIDE_QUERY = '(min-width: 1280px)'

// How long the setup panel's collapse and expand take, which is the page's usual 240ms. The sections,
// the label, the caret and the steps beside the panel all move within it
export const IMPORT_SETUP_MOTION_MS = 240

// How long the page waits, once the setup panel has opened, before the "Last import" card flashes, so
// the user's eye has arrived at the panel first
export const IMPORT_FLASH_PAUSE_MS = 400
