/**
 * Tests reading OFX statements: the same statement in OFX 1.x SGML and 2.x XML reads the
 * same, and a file that is not a bank or credit card statement is refused or left out loudly
 */
import { describe, expect, it, vi } from 'vitest'
import {
  OFX_NO_STATEMENTS_REASON,
  OFX_NOT_READABLE_REASON,
  OFX_ONLY_LEFT_OUT_REASON,
  OFX_STATEMENT_INCOMPLETE_REASON,
  OFX_TOO_LARGE_REASON,
  MAX_OFX_FILE_BYTES,
} from '@/pages/imports/ofx/constants'
import type { OfxFile } from '@/pages/imports/ofx/types'
import { readOfxFile } from '@/pages/imports/ofx/utils/readFile'
import {
  buildInvestmentMessageSet,
  buildMessageSet,
  buildSgmlOfx,
  buildXmlOfx,
  SGML_HEADER,
  toOfxFile,
  wrapMessageSets,
  type FixtureStatement,
} from './fixtures'

async function readFile(contents: string | Uint8Array, name?: string): Promise<OfxFile> {
  const read = await readOfxFile(toOfxFile(contents, name), 'the-file')
  if (read.status !== 'read') throw new Error(read.reason)
  return read.file
}

async function readReason(contents: string | Uint8Array) {
  const read = await readOfxFile(toOfxFile(contents))
  if (read.status !== 'refused') throw new Error('The file was read')
  return read.reason
}

const CHECKING: FixtureStatement = {
  transactions: [
    { posted: '20240115120000', amount: '-12.50', fitId: 'A1', name: 'Corner Cafe', memo: 'Latte' },
    { posted: '20240116', amount: '2500.00', fitId: 'A2', name: 'Payroll' },
  ],
}

describe('reading a bank statement', () => {
  it('reads the same statement alike from OFX 1.x SGML and OFX 2.x XML', async () => {
    const sgml = await readFile(buildSgmlOfx([CHECKING]))
    const xml = await readFile(buildXmlOfx([CHECKING]))

    expect(xml).toEqual(sgml)
    expect(sgml.statements).toHaveLength(1)
    const [statement] = sgml.statements
    expect(statement).toMatchObject({
      kind: 'bank',
      name: 'Checking ending 6789',
      label: 'Checking ending 6789 (CAD)',
      proposedType: 'checking',
      currency: 'CAD',
    })
    expect(statement.transactions).toEqual([
      expect.objectContaining({ date: '2024-01-15', amount: '-12.50', payee: 'Corner Cafe', memo: 'Latte' }),
      expect.objectContaining({ date: '2024-01-16', amount: '2500.00', payee: 'Payroll', memo: null }),
    ])
  })

  it('reads a QFX file, which adds an Intuit-only field to the sign-on, like the OFX file it extends', async () => {
    const qfx = buildSgmlOfx([CHECKING]).replace('<DTSERVER>20240201\n', '<DTSERVER>20240201\n<INTU.BID>3000\n')
    expect(qfx).toContain('<INTU.BID>3000')

    expect(await readFile(qfx, 'statement.qfx')).toEqual(await readFile(buildSgmlOfx([CHECKING]), 'statement.qfx'))
  })

  // The server hashes the account key and the bank ID it is sent, and its tests pin the hash of this
  // pair, so the account key must be built from the routing ID and the account number as it is here
  it("reads the bank account key and the bank's transaction ID as the file wrote them, keeps the file each transaction is in, and null for an ID the file leaves out", async () => {
    const file = await readFile(buildSgmlOfx([{ transactions: [{ fitId: 'A1' }, { fitId: null }] }]), '2024-01.qfx')

    expect(
      file.statements[0].transactions.map(({ bankAccountKey, bankTransactionId, fileName }) => ({
        bankAccountKey,
        bankTransactionId,
        fileName,
      })),
    ).toEqual([
      { bankAccountKey: 'bank:123000456:000123456789', bankTransactionId: 'A1', fileName: '2024-01.qfx' },
      { bankAccountKey: 'bank:123000456:000123456789', bankTransactionId: null, fileName: '2024-01.qfx' },
    ])
  })

  it('reads a file where the browser withholds crypto.subtle and crypto.randomUUID, as on a page opened over plain HTTP', async () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
    try {
      // The stub must really take these away, or this proves nothing about a page on plain HTTP
      expect([crypto.randomUUID, (crypto as { subtle?: unknown }).subtle]).toEqual([undefined, undefined])
      const reads = await Promise.all([
        readOfxFile(toOfxFile(buildSgmlOfx([CHECKING]))),
        readOfxFile(toOfxFile(buildSgmlOfx([CHECKING]))),
      ])

      const origins = reads.map((read) => (read.status === 'read' ? read.file.statements[0].transactions[0] : null))
      expect(origins.map((transaction) => transaction?.bankTransactionId)).toEqual(['A1', 'A1'])
      expect(origins[0]?.fileId).not.toBe(origins[1]?.fileId)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  // The server hashes the card key with the bank's transaction ID, and a card's saved transactions are
  // matched on that hash, so renaming the key's prefix would bring back every transaction already imported
  it('builds the credit card key from the card number', async () => {
    const file = await readFile(buildSgmlOfx([{ kind: 'creditCard', transactions: [{ fitId: '1' }] }]))

    expect(file.statements[0].transactions[0].bankAccountKey).toBe('creditCard:4111111111111111')
    expect(file.statements[0].transactions[0].bankTransactionId).toBe('1')
  })

  it('reads a bank statement and a credit card statement of one file as two statements', async () => {
    const file = await readFile(
      buildSgmlOfx([
        CHECKING,
        { kind: 'creditCard', currency: 'USD', transactions: [{ amount: '-30.00', name: 'Hardware' }] },
      ]),
    )

    expect(
      file.statements.map(({ kind, name, currency, proposedType }) => ({ kind, name, currency, proposedType })),
    ).toEqual([
      { kind: 'bank', name: 'Checking ending 6789', currency: 'CAD', proposedType: 'checking' },
      { kind: 'creditCard', name: 'Credit card ending 1111', currency: 'USD', proposedType: 'credit_card' },
    ])
  })

  it('reads a loan statement like a bank statement, with a payment as a positive amount', async () => {
    const loan: FixtureStatement = {
      kind: 'loan',
      transactions: [
        { amount: '450.00', name: 'Payment', fitId: 'L1' },
        { amount: '-35.00', name: 'Interest' },
      ],
    }
    const sgml = await readFile(buildSgmlOfx([loan]))

    expect(await readFile(buildXmlOfx([loan]))).toEqual(sgml)
    expect(sgml.leftOut).toEqual({ investment: 0 })
    expect(
      sgml.statements.map(({ kind, name, currency, proposedType }) => ({ kind, name, currency, proposedType })),
    ).toEqual([{ kind: 'loan', name: 'Loan ending 6777', currency: 'CAD', proposedType: 'loan' }])
    expect(sgml.statements[0].transactions).toEqual([
      expect.objectContaining({
        bankAccountKey: 'loan:000555666777',
        bankTransactionId: 'L1',
        amount: '450.00',
        payee: 'Payment',
      }),
      expect.objectContaining({ amount: '-35.00', payee: 'Interest' }),
    ])
  })

  it('proposes a mortgage for a mortgage loan statement and a loan for any other', async () => {
    const file = await readFile(
      buildSgmlOfx([
        { kind: 'loan', accountType: 'MORTGAGE', transactions: [{}] },
        { kind: 'loan', accountType: 'STUDENT', accountId: '000999888', transactions: [{}] },
      ]),
    )

    expect(file.statements.map(({ name, proposedType }) => ({ name, proposedType }))).toEqual([
      { name: 'Mortgage ending 6777', proposedType: 'mortgage' },
      { name: 'Loan ending 9888', proposedType: 'loan' },
    ])
  })

  it('refuses a loan statement with no account number', async () => {
    expect(await readReason(buildSgmlOfx([{ kind: 'loan', accountId: null, transactions: [{}] }]))).toBe(
      OFX_STATEMENT_INCOMPLETE_REASON,
    )
  })

  // One account's statement split over two date ranges is one statement to answer, so an account's
  // page takes the file and the Imports page asks for one account
  it('joins two statements of one account and currency into one, numbering its transactions afresh', async () => {
    const second: FixtureStatement = { transactions: [{ fitId: 'X', name: 'Late' }] }
    const file = await readFile(buildSgmlOfx([CHECKING, second]))

    expect(file.statements).toHaveLength(1)
    expect(file.statements[0].name).toBe('Checking ending 6789')
    expect(
      file.statements[0].transactions.map(({ index, bankTransactionId, payee }) => [index, bankTransactionId, payee]),
    ).toEqual([
      [1, 'A1', 'Corner Cafe'],
      [2, 'A2', 'Payroll'],
      [3, 'X', 'Late'],
    ])
  })

  // Combining the files tells the two apart, so a later file finds the currency it belongs to by the id
  // the account has in every file
  it('keeps one account id in two currencies as two statements, each under the account id', async () => {
    const file = await readFile(buildSgmlOfx([CHECKING, { ...CHECKING, currency: 'USD' }]))

    expect(file.statements.map((statement) => [statement.currency, statement.id])).toEqual([
      ['CAD', 'bank:123000456:000123456789'],
      ['USD', 'bank:123000456:000123456789'],
    ])
  })

  it('decodes a 2.x file that declares ISO-8859-1 in its XML declaration', async () => {
    const markup = buildXmlOfx([{ transactions: [{ name: 'Dépanneur', memo: 'Crème', amount: '-3.00' }] }]).replace(
      'encoding="UTF-8"',
      'encoding="ISO-8859-1"',
    )
    const bytes = Uint8Array.from(markup, (character) => character.charCodeAt(0))

    expect(bytes.includes(0xe9)).toBe(true)
    expect((await readFile(bytes)).statements[0].transactions[0]).toMatchObject({ payee: 'Dépanneur', memo: 'Crème' })
  })

  // An empty tag starting with LOAN is a leaf like any other, so the fields after it stay its siblings
  it('reads the fields after an empty loan transaction type', async () => {
    const markup = buildSgmlOfx([
      { kind: 'loan', transactions: [{ name: 'Loan payment', amount: '450.00', posted: '20240115120000' }] },
    ]).replace('<LOANTRNTYPE>PAYMENT', '<LOANTRNTYPE>')

    expect((await readFile(markup)).statements[0].transactions[0]).toMatchObject({
      date: '2024-01-15',
      amount: '450.00',
      payee: 'Loan payment',
    })
  })

  // A lone surrogate is no character, and the server refuses text holding one
  it.each(['&#xD800;', '&#55296;', '&#xDFFF;'])('leaves the entity %s in a name as written', async (entity) => {
    const file = await readFile(buildSgmlOfx([{ transactions: [{ name: `Cafe ${entity}`, memo: 'Tea &#x1F375;' }] }]))
    const { payee, memo } = file.statements[0].transactions[0]

    expect(payee).toBe(`Cafe ${entity}`)
    expect(memo).toBe('Tea 🍵')
  })

  it('reads the date a stamp starts with, the amount with a comma decimal, and entities in names', async () => {
    const file = await readFile(
      buildSgmlOfx([
        {
          transactions: [
            {
              posted: '20240229235959.000[-5:EST]',
              amount: '-1234,50',
              name: 'Fish &amp; Chips &amp;lt;',
              memo: 'Table &#35;4',
            },
          ],
        },
      ]),
    )

    expect(file.statements[0].transactions[0]).toMatchObject({
      date: '2024-02-29',
      amount: '-1234.50',
      payee: 'Fish & Chips &lt;',
      memo: 'Table #4',
    })
  })

  // A dash taken for text would leave the amount unreadable or bring money out in as money in
  it.each([
    ['a Unicode hyphen', '‐', '-5.00'],
    ['an en dash', '–', '-5.00'],
    ['an em dash', '—', '-5.00'],
    ['a true minus', '−', '-5.00'],
    ['a fullwidth hyphen-minus', '－', '-5.00'],
    ['a plus sign', '+', '5.00'],
  ])('reads %s before an amount as its sign', async (_name, sign, expected) => {
    // Version 2 is UTF-8, where these characters survive decoding that 1.x's Windows-1252 would mangle
    const file = await readFile(buildXmlOfx([{ transactions: [{ amount: `${sign}5.00` }] }]))

    expect(file.statements[0].transactions[0].amount).toBe(expected)
  })

  it('leaves an amount with a dash anywhere but first unreadable', async () => {
    const file = await readFile(buildXmlOfx([{ transactions: [{ amount: '5–5.00' }, { amount: '5.00−' }] }]))

    expect(file.statements[0].transactions.map(({ amount }) => amount)).toEqual([null, null])
  })

  it('keeps a transaction with an unreadable date or amount, with that value left null', async () => {
    const file = await readFile(
      buildSgmlOfx([
        {
          transactions: [
            { posted: '20240230', amount: '-5.00' },
            { posted: '20240110', amount: 'twelve' },
            { posted: '20240110', amount: '-5.00', name: 'Fine' },
          ],
        },
      ]),
    )

    expect(file.statements[0].transactions.map(({ date, amount }) => ({ date, amount }))).toEqual([
      { date: null, amount: '-5.00' },
      { date: '2024-01-10', amount: null },
      { date: '2024-01-10', amount: '-5.00' },
    ])
  })

  it('decodes a 1.x file that declares Windows-1252', async () => {
    const markup = buildSgmlOfx([{ transactions: [{ name: 'Café', amount: '-3.00' }] }])
    const bytes = Uint8Array.from(markup, (character) => character.charCodeAt(0))

    expect((await readFile(bytes)).statements[0].transactions[0].payee).toBe('Café')
  })

  it('reads the Windows-1252 en dash byte of a 1.x amount as a minus', async () => {
    const markup = buildSgmlOfx([{ transactions: [{ amount: '¤5.00' }] }])
    // Byte 0x96 is the en dash in Windows-1252, which is how a word processor writes a minus there
    const bytes = Uint8Array.from(markup, (character) => (character === '¤' ? 0x96 : character.charCodeAt(0)))

    expect(bytes.includes(0x96)).toBe(true)
    expect((await readFile(bytes)).statements[0].transactions[0].amount).toBe('-5.00')
  })

  it.each(['ISO-8859-1', 'iso-8859-1'])('decodes a 1.x file that declares %s', async (charset) => {
    const markup = buildMessageSet({ transactions: [{ name: 'Dépanneur', memo: 'Crème', amount: '-3.00' }] }, false)
    const text = wrapMessageSets([markup], SGML_HEADER.replace('CHARSET:1252', `CHARSET:${charset}`))
    const bytes = Uint8Array.from(text, (character) => character.charCodeAt(0))

    expect(bytes.includes(0xe9)).toBe(true)
    expect((await readFile(bytes)).statements[0].transactions[0]).toMatchObject({ payee: 'Dépanneur', memo: 'Crème' })
  })

  it('decodes UTF-8 where the header declares no legacy charset', async () => {
    const text = wrapMessageSets(
      [buildMessageSet({ transactions: [{ name: 'Dépanneur', amount: '-3.00' }] }, false)],
      SGML_HEADER.replace('CHARSET:1252', 'CHARSET:NONE'),
    )

    expect((await readFile(new TextEncoder().encode(text))).statements[0].transactions[0].payee).toBe('Dépanneur')
  })

  // An SGML tag with nothing after it is an empty value, so the tags that follow stay siblings
  it('keeps the payee and memo that follow an empty tag in a 1.x transaction', async () => {
    const file = await readFile(
      buildSgmlOfx([
        {
          transactions: [
            { extra: '<CHECKNUM>\n', name: 'Cafe', memo: 'Rent', amount: '-3.00' },
            { name: '', memo: 'Only a memo', amount: '-4.00' },
          ],
        },
      ]),
    )

    expect(file.statements[0].transactions).toEqual([
      expect.objectContaining({ payee: 'Cafe', memo: 'Rent', amount: '-3.00' }),
      expect.objectContaining({ payee: null, memo: 'Only a memo', amount: '-4.00' }),
    ])
  })

  // A CURRENCY block says the amount is in that currency. An ORIGCURRENCY block only records the
  // foreign amount the statement-currency amount was converted from
  it('reads only a CURRENCY block naming another currency as an amount in it', async () => {
    const block = (tag: string, code: string) => `<${tag}>\n<CURRATE>0.75\n<CURSYM>${code}\n</${tag}>\n`
    const file = await readFile(
      buildSgmlOfx([
        {
          transactions: [
            { extra: block('CURRENCY', 'USD'), amount: '-1.00' },
            { extra: block('ORIGCURRENCY', 'eur'), amount: '-2.00' },
            { extra: block('CURRENCY', 'CAD'), amount: '-3.00' },
            { amount: '-4.00' },
          ],
        },
      ]),
    )

    expect(file.statements[0].transactions.map((transaction) => transaction.otherCurrency)).toEqual([
      'USD',
      null,
      null,
      null,
    ])
  })
})

describe('a file that crashes the reader', () => {
  it('refuses a file with thousands of unclosed tags as not a statement, instead of failing', async () => {
    const markup = `<OFX>${'<STMTTRNRS>'.repeat(10_000)}`

    expect(await readReason(markup)).toBe(OFX_NOT_READABLE_REASON)
  })

  it('skips a comment before a value', async () => {
    const plain = buildSgmlOfx([CHECKING])
    const commented = plain.replace('<NAME>Corner', '<NAME><!-- card -->Corner')

    expect(commented).not.toBe(plain)
    expect(await readFile(commented)).toEqual(await readFile(plain))
  })

  it.each([
    ['a plain value', 'Payr', 'Payr'],
    ['a value starting like a declaration', '<!Payroll', '!Payroll'],
  ])('keeps %s where the file is cut short', async (_, written, payee) => {
    const plain = buildSgmlOfx([CHECKING])
    const cut = `${plain.slice(0, plain.indexOf('<NAME>Payroll'))}<NAME>${written}`

    expect((await readFile(cut)).statements[0].transactions.map((transaction) => transaction.payee)).toEqual([
      'Corner Cafe',
      payee,
    ])
  })

  // Reading on to the end of the file from each opening would take minutes
  it.each(['<!', '<?'])('gets through a 1 MB file of unclosed %s within seconds', async (opening) => {
    const markup = `<OFX>${opening.repeat(500_000)}`
    const startedAt = performance.now()

    expect(await readReason(markup)).toBe(OFX_NO_STATEMENTS_REASON)
    expect(performance.now() - startedAt).toBeLessThan(4000)
  })

  it('refuses a file the reader throws on as not a statement', async () => {
    const hostile = {
      size: 1,
      name: 'statement.ofx',
      arrayBuffer: () => Promise.reject(new Error('boom')),
    } as unknown as File

    expect(await readOfxFile(hostile)).toEqual({ status: 'refused', reason: OFX_NOT_READABLE_REASON })
  })
})

describe('statements the import leaves out or refuses', () => {
  it('counts the investment statements it leaves out beside the ones it reads', async () => {
    const markup = wrapMessageSets([buildInvestmentMessageSet(2), buildMessageSet(CHECKING, false)])
    const file = await readFile(markup)

    expect(file.leftOut).toEqual({ investment: 2 })
    expect(file.statements).toHaveLength(1)
  })

  it('refuses a file holding only investment statements, saying so', async () => {
    const markup = wrapMessageSets([buildInvestmentMessageSet(1)])

    expect(await readReason(markup)).toBe(OFX_ONLY_LEFT_OUT_REASON)
  })

  it('refuses an OFX file with no statement in it', async () => {
    expect(await readReason(wrapMessageSets([]))).toBe(OFX_NO_STATEMENTS_REASON)
  })

  it('refuses a CSV file renamed to .ofx', async () => {
    expect(await readReason('Date,Amount,Description\n2024-01-15,-12.50,Cafe\n')).toBe(OFX_NOT_READABLE_REASON)
  })

  it.each([
    ['a currency', { currency: null }],
    ['an account number', { accountId: null }],
  ])('refuses a statement with no %s', async (_label, missing) => {
    expect(await readReason(buildSgmlOfx([{ ...CHECKING, ...missing }]))).toBe(OFX_STATEMENT_INCOMPLETE_REASON)
  })

  it('refuses a file over the size the import reads without decoding it', async () => {
    const read = await readOfxFile(new File([new Uint8Array(MAX_OFX_FILE_BYTES + 1)], 'big.ofx'))

    expect(read).toEqual({ status: 'refused', reason: OFX_TOO_LARGE_REASON })
  })
})
