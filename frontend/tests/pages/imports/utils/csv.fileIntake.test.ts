/**
 * Tests what the importer accepts as a file, driving real CSV text through the reader rather than
 * handing it records, so the parser's own reading of quotes, line endings and column counts is what
 * is under test
 */
import { describe, expect, it } from 'vitest'
import { readFireflyCsvFile } from '@/pages/imports/firefly/utils'
import { MAX_IMPORT_FILE_BYTES, MAX_IMPORT_ROWS, readCsvFile } from '@/pages/imports/utils'

const SUPPORTED_CURRENCY_CODES = new Set(['CAD', 'USD'])

/**
 * Stages CSV text the way an upload does
 */
function stage(csv: string, requireDataRows = true) {
  return readCsvFile(new File([csv], 'statement.csv'), SUPPORTED_CURRENCY_CODES, { requireDataRows })
}

/**
 * Stands in for a file of the given size without allocating one, since only the size is read before
 * the file is refused
 */
function stageOversizedFile(size: number) {
  const file = new File(['Date,Amount\n2026-01-01,-5.00\n'], 'statement.csv')
  Object.defineProperty(file, 'size', { value: size })

  return readCsvFile(file, SUPPORTED_CURRENCY_CODES, { requireDataRows: true })
}

describe('reading a file whose rows would otherwise merge or vanish', () => {
  it('keeps two transactions apart when the file mixes line endings', async () => {
    // The parser guesses the ending by majority, so the one line ending the other way used to be
    // read as part of the cell before it, joining two transactions into a single row with no
    // complaint from the parser at all
    const draft = await stage('Date,Amount\r\n2026-01-01,5.00\n2026-01-02,6.00\r\n')

    expect(draft.error).toBeNull()
    expect(draft.rows).toHaveLength(2)
    expect(draft.rows[0]).toEqual({ Date: '2026-01-01', Amount: '5.00' })
    expect(draft.rows[1]).toEqual({ Date: '2026-01-02', Amount: '6.00' })
  })

  it('refuses a file whose quoted value is never closed', async () => {
    const draft = await stage('Date,Merchant,Amount\n2026-01-01,"Acme,-5.00\n2026-01-02,Beta,-6.00\n')

    expect(draft.error).toContain('never closed')
    expect(draft.rows).toHaveLength(0)
  })

  // The parser steps past a stray quote inside a field and keeps the row, so the file is whole and
  // refusing it would cost an import that loses nothing
  it('keeps a file whose stray quote the parser read through', async () => {
    const draft = await stage('Date,Merchant,Amount\n2026-01-01,ACME"S,-5.00\n2026-01-02,Beta,-6.00\n')

    expect(draft.error).toBeNull()
    expect(draft.rows).toHaveLength(2)
    expect(draft.rows[0].Merchant).toBe('ACME"S')
  })

  it('refuses a file with junk after a closing quote', async () => {
    const draft = await stage('Date,Amount\n"2026-01-01"x,5.00\n2026-01-02,6.00\n')

    expect(draft.error).toContain('never closed')
  })

  it('refuses a row carrying more values than there are columns', async () => {
    // An unquoted comma inside a company name, which used to stage the amount under the merchant
    // heading and drop the real amount entirely
    const draft = await stage('Date,Merchant,Amount\n2026-01-01,Acme, Inc,-5.00\n')

    expect(draft.error).toContain('Row 1')
    expect(draft.error).toContain('4 values against 3 columns')
  })

  it('still pads a row carrying fewer values than there are columns', async () => {
    // A trailing summary line is this shape, and it reaches the preview to be judged there rather
    // than taking the whole file down
    const draft = await stage('Date,Merchant,Amount\n2026-01-01,Acme,-5.00\nTotal\n')

    expect(draft.error).toBeNull()
    expect(draft.rows).toHaveLength(2)
    expect(draft.rows[1]).toEqual({ Date: 'Total', Merchant: '', Amount: '' })
  })

  it('gives a repeated heading a name no other column has taken', async () => {
    // Counting occurrences alone gave the third column the second one's name, and a row is keyed by
    // name, so the second column's values were overwritten while the column count still read three
    const draft = await stage('Amount,Amount 2,Amount\n1.00,2.00,3.00\n')

    expect(draft.error).toBeNull()
    expect(draft.headers).toEqual(['Amount', 'Amount 2', 'Amount 3'])
    expect(draft.rows[0]).toEqual({ Amount: '1.00', 'Amount 2': '2.00', 'Amount 3': '3.00' })
  })
})

describe('bounding what the importer will read', () => {
  it('refuses a file past the size it reads, without reading it', async () => {
    const draft = await stageOversizedFile(MAX_IMPORT_FILE_BYTES + 1)

    expect(draft.error).toContain('the importer reads files up to')
    expect(draft.rows).toHaveLength(0)
  })

  it('stages a file at exactly the size it reads', async () => {
    const draft = await stageOversizedFile(MAX_IMPORT_FILE_BYTES)

    expect(draft.error).toBeNull()
  })

  it('refuses a file past the row count it reads', async () => {
    const rows = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, index) => `2026-01-01,${index}`)
    const draft = await stage(`Date,Amount\n${rows.join('\n')}\n`)

    expect(draft.error).toContain('the importer reads up to')
    expect(draft.rows).toHaveLength(0)
  })
})

describe('bounding what the Firefly III migration will read', () => {
  it('names the migrator in the refusal of too many rows', async () => {
    const rows = Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, index) => `2026-01-01,${index}`)
    const file = new File([`Date,Amount\n${rows.join('\n')}\n`], 'transactions.csv')
    const draft = await readFireflyCsvFile(file, 'transactions', SUPPORTED_CURRENCY_CODES)

    expect(draft.error).toContain('the migrator reads up to')
    expect(draft.error).not.toContain('importer')
  })

  it('names the migrator in the refusal of a file too big', async () => {
    const file = new File(['Date,Amount\n'], 'transactions.csv')
    Object.defineProperty(file, 'size', { value: MAX_IMPORT_FILE_BYTES + 1 })
    const draft = await readFireflyCsvFile(file, 'transactions', SUPPORTED_CURRENCY_CODES)

    expect(draft.error).toContain('the migrator reads files up to')
    expect(draft.error).not.toContain('importer')
  })
})

describe('deciding a file is not a readable table', () => {
  it('refuses text in a two-byte encoding, which decodes to nulls rather than to replacements', async () => {
    // Every other byte of a UTF-16 export is a null, which decodes to a character the reader can
    // read, so counting the replacements the decoder wrote would let the file through
    const draft = await stage('D\u0000a\u0000t\u0000e\u0000,\u0000A\u0000m\u0000t\u0000\n')

    expect(draft.error).toContain('This file is not readable.')
  })

  it('refuses a file that is mostly characters the decoder could not read', async () => {
    const draft = await stage(`${'\uFFFD'.repeat(40)},${'\uFFFD'.repeat(40)}\n`)

    expect(draft.error).toContain('This file is not readable.')
  })

  it('stages a file with a few unreadable characters, saying how many', async () => {
    // A single-byte encoding such as Windows-1252 loses only its accented characters and the rest of
    // the file still reads, so locking the import out would cost more than it saves
    const draft = await stage('Date,Merchant,Amount\n2026-01-01,Caf\uFFFD Bleu,-5.00\n2026-01-02,Boulangerie,-6.00\n')

    expect(draft.error).toBeNull()
    expect(draft.notice).toBe('1 character could not be read')
    expect(draft.rows).toHaveLength(2)
  })

  // The Firefly III flow shares the reader and offers no Separator choice, so it isn't pointed to one
  it('refuses a file of one column', async () => {
    const draft = await stage('Amount\n5.00\n6.00\n')

    expect(draft.error).toBe(
      'Only one column was found. Check this is a CSV whose fields are separated by a comma or semicolon.',
    )
  })

  // The reader takes only commas and semicolons, so a file split by tabs or pipes reads as one column
  it.each(['\t', '|'])('refuses a file separated by %j', async (delimiter) => {
    const draft = await stage(`Date${delimiter}Amount\n2026-01-01${delimiter}-5.00\n2026-01-02${delimiter}-6.00\n`)

    expect(draft.error).toBe(
      'Only one column was found. Check this is a CSV whose fields are separated by a comma or semicolon.',
    )
  })

  it('refuses a heading row with nothing under it', async () => {
    const draft = await stage('Date,Merchant,Amount\n')

    expect(draft.error).toContain('no transactions under it')
  })

  it('stages a heading row with nothing under it where the flow allows one', async () => {
    const draft = await stage('name,active,start_date,currency_code,amount\n', false)

    expect(draft.error).toBeNull()
    expect(draft.rows).toHaveLength(0)
    expect(draft.headers).toHaveLength(5)
  })

  it('refuses an entirely empty file', async () => {
    const draft = await stage('')

    expect(draft.error).toBe('This file has no readable rows.')
  })
})

describe('keeping what the reader already handled', () => {
  it('reads a quoted value carrying the delimiter and a newline', async () => {
    const draft = await stage('Date,Notes,Amount\n2026-01-01,"Paid ""in full"", see\nledger",-5.00\n')

    expect(draft.error).toBeNull()
    expect(draft.rows).toHaveLength(1)
    expect(draft.rows[0].Notes).toBe('Paid "in full", see\nledger')
  })

  it('reads a file written entirely with carriage returns', async () => {
    const draft = await stage('Date,Amount\r2026-01-01,5.00\r2026-01-02,6.00\r')

    expect(draft.error).toBeNull()
    expect(draft.rows).toHaveLength(2)
  })

  it('reads a file starting with a byte order mark', async () => {
    const draft = await stage('\uFEFFDate,Amount\n2026-01-01,5.00\n')

    expect(draft.error).toBeNull()
    expect(draft.headers).toEqual(['Date', 'Amount'])
  })

  it('reads a semicolon-separated file', async () => {
    const draft = await stage('Date;Merchant;Amount\n2026-01-01;Acme;-5.00\n')

    expect(draft.error).toBeNull()
    expect(draft.headers).toEqual(['Date', 'Merchant', 'Amount'])
  })

  it('keeps a quoted semicolon inside an ordinary comma-separated file', async () => {
    const draft = await stage('Date,Notes,Amount\n2026-01-01,"first; second",-5.00\n')

    expect(draft.error).toBeNull()
    expect(draft.headers).toEqual(['Date', 'Notes', 'Amount'])
    expect(draft.rows[0].Notes).toBe('first; second')
  })

  it('keeps an unquoted pipe inside an ordinary comma-separated file', async () => {
    const draft = await stage('Date,Notes,Amount\n2026-01-01,first|second,-5.00\n')

    expect(draft.error).toBeNull()
    expect(draft.headers).toEqual(['Date', 'Notes', 'Amount'])
    expect(draft.rows[0].Notes).toBe('first|second')
  })

  it('keeps repeated header words inside notes in a headerless comma file', async () => {
    const draft = await stage('2026-01-01,5.00,Date;Amount;Notes\n2026-01-02,6.00,Date;Amount;Notes\n')

    expect(draft.error).toBeNull()
    expect(draft.hasHeaderRow).toBe(false)
    expect(draft.headers).toEqual(['Column 1', 'Column 2', 'Column 3'])
    expect(draft.rows).toEqual([
      { 'Column 1': '2026-01-01', 'Column 2': '5.00', 'Column 3': 'Date;Amount;Notes' },
      { 'Column 1': '2026-01-02', 'Column 2': '6.00', 'Column 3': 'Date;Amount;Notes' },
    ])
  })

  it.each([
    ['different dates', ['2026-02-01', '2026-02-02']],
    ['the transaction dates', ['2026-01-01', '2026-01-02']],
  ])('keeps %s inside notes in a headerless comma file', async (_description, noteDates) => {
    const draft = await stage(
      `2026-01-01,5.00,Date;${noteDates[0]};Amount\n` + `2026-01-02,6.00,Date;${noteDates[1]};Amount\n`,
    )

    expect(draft.error).toBeNull()
    expect(draft.hasHeaderRow).toBe(false)
    expect(draft.headers).toEqual(['Column 1', 'Column 2', 'Column 3'])
    expect(draft.rows).toEqual([
      { 'Column 1': '2026-01-01', 'Column 2': '5.00', 'Column 3': `Date;${noteDates[0]};Amount` },
      { 'Column 1': '2026-01-02', 'Column 2': '6.00', 'Column 3': `Date;${noteDates[1]};Amount` },
    ])
  })
})

describe('surfacing a failure the reader itself could not recover from', () => {
  /**
   * Stands in for a file whose read rejects, since a real File offers no way to make that happen
   */
  function stageUnreadableFile(rejection: unknown) {
    const file = new File(['Date,Amount\n2026-01-01,-5.00\n'], 'statement.csv')
    file.text = () => Promise.reject(rejection)

    return readCsvFile(file, SUPPORTED_CURRENCY_CODES, { requireDataRows: true })
  }

  it('reports the underlying message when reading the file rejects', async () => {
    const draft = await stageUnreadableFile(new Error('boom'))

    expect(draft.error).toBe('Unable to parse CSV: boom')
    expect(draft.rows).toEqual([])
    expect(draft.headers).toEqual([])
  })

  it('falls back to a generic message when the rejection carries no Error', async () => {
    const draft = await stageUnreadableFile('boom')

    expect(draft.error).toBe('Unable to read file')
  })
})

describe('allowing one unreadable character in a file too short for the share rule alone to catch it', () => {
  // Math.floor(19 * 0.05) is 0, which used to refuse a 19-character file outright for a single
  // unreadable character before the share rule could ever apply
  it('stages a 19-character file carrying one replacement character', async () => {
    const draft = await stage('Date,Amount\n2026,\uFFFD\n')

    expect(draft.error).toBeNull()
    expect(draft.notice).toBe('1 character could not be read')
  })

  it('counts more than one replacement character once the file is long enough for the share rule to govern', async () => {
    const draft = await stage('Date,Merchant,Amount\n2026-01-01,Caf\uFFFD Bleu,-5.00\n2026-01-02,Bo\uFFFDte,-6.00\n')

    expect(draft.error).toBeNull()
    expect(draft.notice).toBe('2 characters could not be read')
  })
})

describe('staging a file at exactly the row count it reads', () => {
  it('accepts a file whose data rows equal the row limit', async () => {
    const rows = Array.from({ length: MAX_IMPORT_ROWS }, (_, index) => `2026-01-01,${index}`)
    const draft = await stage(`Date,Amount\n${rows.join('\n')}\n`)

    expect(draft.error).toBeNull()
  })
})

describe('carrying header detection onto a file actually read', () => {
  it('marks a headerless file with generated column names', async () => {
    // The detection rule itself is covered on the same input elsewhere; what is new here is that
    // reading a real file carries both hasHeaderRow and the generated headers onto the draft
    const draft = await stage('2026-01-01,-5.00\n2026-01-02,-6.00\n')

    expect(draft.hasHeaderRow).toBe(false)
    expect(draft.headers).toEqual(['Column 1', 'Column 2'])
  })

  it('keeps the first transaction in a headerless localized semicolon file', async () => {
    const draft = await stage('31.08.2026;CHF100,99\n01.09.2026;CHF200,00\n')

    expect(draft.error).toBeNull()
    expect(draft.hasHeaderRow).toBe(false)
    expect(draft.rows).toHaveLength(2)
    expect(draft.rows[0]).toEqual({ 'Column 1': '31.08.2026', 'Column 2': 'CHF100,99' })
  })
})

describe('creating a fresh id for each read', () => {
  it('gives two reads of the same file different ids, while keeping its name and size', async () => {
    const file = new File(['Date,Amount\n2026-01-01,-5.00\n'], 'statement.csv')

    const first = await readCsvFile(file, SUPPORTED_CURRENCY_CODES, { requireDataRows: true })
    const second = await readCsvFile(file, SUPPORTED_CURRENCY_CODES, { requireDataRows: true })

    expect(first.id).not.toBe(second.id)
    expect(first.name).toBe('statement.csv')
    expect(first.size).toBe(file.size)
  })
})

describe('reading a file with the separator the user chose', () => {
  const read = (csv: string, options: Partial<Parameters<typeof readCsvFile>[2]> = {}) =>
    readCsvFile(new File([csv], 'statement.csv'), SUPPORTED_CURRENCY_CODES, {
      requireDataRows: true,
      offersReadingChoices: true,
      ...options,
    })

  it('reports the separator it detected', async () => {
    const draft = await read('Date;Amount\n2026-01-01;-5.00\n2026-01-02;-6.00\n')

    expect(draft.delimiter).toEqual(';')
    expect(draft.headers).toEqual(['Date', 'Amount'])
  })

  // Every line holds one of each, so only the choice decides which splits the columns
  it('reads with the chosen separator in place of the detected one', async () => {
    const csv = 'Date,Amount;Ref\n2026-01-01,-5.00;A1\n2026-01-02,-6.00;B2\n'

    const bySemicolon = await read(csv, { delimiter: ';' })
    const byComma = await read(csv, { delimiter: ',' })

    expect([Object.values(bySemicolon.rows.at(-1)!), bySemicolon.delimiter]).toEqual([['2026-01-02,-6.00', 'B2'], ';'])
    expect([Object.values(byComma.rows.at(-1)!), byComma.delimiter]).toEqual([['2026-01-02', '-6.00;B2'], ','])
  })

  // A file read as one column is pointed at the Separator choice, and keeps the separator it was read
  // with so the choice can show it
  it('points a file read as one column to the Separator choice', async () => {
    const draft = await read('Date;Amount\n2026-01-01;-5.00\n', { delimiter: ',' })

    expect(draft.error).toBe('Only one column was found. Choose the separator your file uses under Separator.')
    expect(draft.delimiter).toEqual(',')
    expect((await read('Amount\n5.00\n6.00\n')).delimiter).toBe(',')
  })
})

describe('guessing the separator of a file with lines above its headings', () => {
  const HEADINGS = 'Data mov.;Data valor;Descrição;Débito;Crédito;Saldo contab.;Saldo disponível'
  const ROWS = [
    '05-03-2026;05-03-2026;COMPRA CONTINENTE LISBOA;45,20;;1 254,80;1 254,80',
    '06-03-2026;07-03-2026;TRF SALARIO;;1 800,00;3 054,80;3 054,80',
  ]
  const read = (csv: string) =>
    readCsvFile(new File([csv], 'statement.csv'), SUPPORTED_CURRENCY_CODES, {
      requireDataRows: true,
      offersReadingChoices: true,
    })

  // The account line and the decimal commas leave the guesser with commas it cannot tell from the
  // separator, and the lines above the table used to be judged as part of the reading
  it.each([
    ['one line', ['Conta;0123456789012']],
    [
      'several lines',
      [
        'Consulta de movimentos;',
        'Conta;0123456789012',
        'Moeda;EUR',
        'Data inicial;01-03-2026',
        'Data final;31-03-2026',
        ';',
      ],
    ],
  ])('reads the semicolon separator and heading line of a decimal-comma file with %s above', async (_name, above) => {
    const draft = await read([...above, HEADINGS, ...ROWS].join('\n'))
    const withoutLines = await read([HEADINGS, ...ROWS].join('\n'))

    expect(draft.error).toBeNull()
    expect(draft.delimiter).toBe(';')
    expect(draft.hasHeaderRow).toBe(true)
    expect(draft.headers).toEqual(withoutLines.headers)
    expect(draft.headers[0]).toBe('Data mov.')
    expect(draft.rows).toHaveLength(2)
  })
})
