"""Bank sync schemas"""

import uuid
from datetime import date, datetime
from typing import Annotated, Literal, Self

from pydantic import BaseModel, Field, SecretStr, model_validator

from app.models.bank_connection import PROVIDER_ID_MAX_LENGTH, BankImportKind, BankLinkState, ConnectsFrom, UnavailableReason
from app.models.bank_transaction import EditableBankField
from app.models.base import AccountType
from app.schemas.limits import (
    MAX_BANK_NICKNAME_INPUT_LENGTH,
    MAX_EXTERNAL_ACCOUNT_ID_LENGTH,
    MAX_TOKEN_LENGTH,
    SignedMinorUnits,
)
from app.schemas.names import TrimmedName
from app.schemas.request_model import RequestModel
from app.utils.date_window import WindowDate

# Running while a sync is fetching the import's next part or could fetch it now. Waiting while a
# failed attempt waits to retry, the bank needs a sign-in, or the provider refused the connection's
# credential, and waiting on the budget until the connection's daily request budget frees a request
BankImportState = Literal["running", "waiting", "waiting_on_budget"]

# The one state every surface shows for a live link, in the order the first that applies wins: what
# only the user can fix, bank sync paused until the owner sets up two-factor sign-in, a sync the
# provider refused that waits for Sync now, an import fetching or waiting on the request budget, a
# pause of the owner's automatic syncing, the review pause, a sync fetching, the review warning, a
# retry, and otherwise synced
BankSyncState = Literal[
    "reconnect_needed",
    "two_factor_needed",
    "bank_signin_needed",
    "choose_account",
    "sync_stopped",
    "importing",
    "import_waiting_on_budget",
    "sync_paused",
    "paused",
    "syncing",
    "review_warning",
    "retrying",
    "synced",
]


# More fields than any provider's connect form has, so a body can't send a pile of them
MAX_CREDENTIAL_FIELDS = 8

# The most bank accounts one save sets up, several times what a user with many accounts holds
MAX_SET_UP_ACCOUNTS = 200


class CredentialRequest(RequestModel):
    """A request body carrying credentials the user supplied. No refusal of the body may repeat them"""

    # Each of the provider's credential fields by its key. Each value is a secret, such as a setup
    # token: it is claimed once and never stored, logged or shown, so printing the request masks it
    credentials: dict[str, Annotated[SecretStr, Field(max_length=MAX_TOKEN_LENGTH)]] = Field(max_length=MAX_CREDENTIAL_FIELDS)

    @model_validator(mode="before")
    @classmethod
    def _mask_credentials(cls, value: object) -> object:
        """Mask every credential before the fields are checked

        A refusal holds what it refused, such as the whole body for a missing field, so anything that
        printed the refusal would show it. Anything but an object, such as a body sent as text, is
        replaced, since a credential could be anywhere in it. A field the model doesn't list keeps its
        name, so it is refused, and loses its value, since a credential could be sent under another name.
        Credentials that aren't an object of text are replaced with null, so they are still refused

        Args:
            value: The request body as sent

        Returns:
            The body's fields with the credentials masked, or None for a body that isn't an object
        """
        if not isinstance(value, dict):
            return None
        fields = {name: sent if name in cls.model_fields else None for name, sent in value.items()}
        if "credentials" in fields:
            credentials = fields["credentials"]
            readable = isinstance(credentials, dict) and all(
                isinstance(key, str) and isinstance(text, str) for key, text in credentials.items()
            )
            fields["credentials"] = {key: SecretStr(text) for key, text in credentials.items()} if readable else None
        return fields


class CreateBankConnectionRequest(CredentialRequest):
    """A credential to claim as a new connection"""

    provider: str = Field(max_length=PROVIDER_ID_MAX_LENGTH)

    # Blank means none. The stored length is checked where the refusal can say it in a sentence
    nickname: TrimmedName | None = Field(None, max_length=MAX_BANK_NICKNAME_INPUT_LENGTH)


class ReconnectBankConnectionRequest(CredentialRequest):
    """A new credential for a connection whose old one the provider rejected"""


# The longest state a return carries. The app makes 43 characters, and the bank hands it back as it came
MAX_AUTHORIZATION_STATE_LENGTH = 128

# The longest one-time code or error a bank's return is read from
MAX_AUTHORIZATION_CODE_LENGTH = 2048
MAX_AUTHORIZATION_ERROR_LENGTH = 256


class StartBankAuthorizationRequest(CredentialRequest):
    """The credential fields of a provider that connects by signing in at the bank, to start that sign-in"""

    provider: str = Field(max_length=PROVIDER_ID_MAX_LENGTH)

    # Blank means none. The length is checked where the refusal can say it in a sentence. A reconnection
    # keeps its connection's nickname, so naming one there is refused
    nickname: TrimmedName | None = Field(None, max_length=MAX_BANK_NICKNAME_INPUT_LENGTH)

    # Set to give a rejected connection a new credential in place of adding a connection
    connection_id: uuid.UUID | None = None

    # The account whose link flow started this, so the return goes back to it
    return_account_id: uuid.UUID | None = None


class StartBankAuthorizationResponse(BaseModel):
    """Where to send the user to sign in"""

    url: str


class FinishBankAuthorizationRequest(RequestModel):
    """What the bank sent the user back with: the state the sign-in started with, and a code or a refusal"""

    state: str = Field(min_length=1, max_length=MAX_AUTHORIZATION_STATE_LENGTH)
    code: str | None = Field(default=None, min_length=1, max_length=MAX_AUTHORIZATION_CODE_LENGTH)
    error: str | None = Field(default=None, min_length=1, max_length=MAX_AUTHORIZATION_ERROR_LENGTH)

    @model_validator(mode="after")
    def _require_an_answer(self) -> Self:
        """Refuse a return that carries neither a code nor an error"""
        if self.code is None and self.error is None:
            raise ValueError("A bank's return carries a code or an error")
        return self


class UpdateBankConnectionRequest(RequestModel):
    """A connection's new nickname, and a blank or null one brings back the provider's name"""

    # Required, so an empty body can't clear it by accident
    nickname: TrimmedName | None = Field(max_length=MAX_BANK_NICKNAME_INPUT_LENGTH)


class BankRequestBudgetResponse(BaseModel):
    """A connection's requests to its provider over the last 24 hours"""

    # Null once the provider is no longer installed, when nothing is sent and none are counted
    limit: int | None
    used: int

    # When the next request can be sent once the budget is spent, null while one is free
    available_again_at: datetime | None

    # Whether the provider's word that its quota is spent, rather than the connection's own limit over
    # the last 24 hours, holds the next request back
    held_by_provider: bool


class ConnectionBankAccountResponse(BaseModel):
    """A bank account a connection last listed"""

    external_id: str
    name: str
    institution_name: str

    # The ISO 4217 code, or the provider's own currency exactly as sent
    currency: str

    # True for a currency of the provider's own. No account can take it
    custom_currency: bool
    linked_account_id: uuid.UUID | None

    # The account made from it without a link, since bank sync doesn't take that type
    set_up_account_id: uuid.UUID | None

    # The accounts that could take it, decided by the bank-linking eligibility check
    eligible_account_ids: list[uuid.UUID]

    # True while the account linked to it through this connection waits on the user signing in to
    # its bank again at the provider. Never set on a rejected connection, since it needs reconnecting first
    signin_needed: bool

    # What the provider said about that bank login, quoted under its name. None where it sent no message,
    # and unless signin_needed is set
    signin_needed_message: str | None


class ChooseAgainLinkResponse(BaseModel):
    """A link through a connection whose bank account the provider no longer lists as before"""

    account_id: uuid.UUID

    # The bank account's name as it was when the provider last listed it as before
    external_account_name: str


class BankConnectionResponse(BaseModel):
    """One of the user's provider credentials, described without the credential itself"""

    id: uuid.UUID
    provider: str

    # The provider's name, the one its connection stored once the provider is no longer installed,
    # and the site where its bank logins are managed, None once it is no longer installed
    provider_name: str
    provider_site: str | None

    # False once the provider is no longer installed on this server, when the connection syncs
    # nothing and keeps what it brought in
    provider_available: bool
    nickname: str | None

    # The host the credential reaches, the only part of it ever shown
    server_label: str
    created_at: datetime
    status: Literal["active", "credential_rejected"]

    # Kept while a rejected credential waits for a reconnect
    accounts: list[ConnectionBankAccountResponse]

    # The connection's links that stopped syncing until the user chooses each one's bank account again
    choose_again_links: list[ChooseAgainLinkResponse]

    # True while a discovery is queued or running, such as after a claim whose own discovery failed
    discovery_pending: bool
    request_budget: BankRequestBudgetResponse


class ReconnectBankConnectionResponse(BaseModel):
    """What replacing a rejected credential did to the accounts linked through the connection"""

    connection: BankConnectionResponse

    # Accounts whose bank account came back unchanged. They resume syncing
    resumed_account_ids: list[uuid.UUID]

    # Accounts whose bank account came back under a new identity. They wait for it to be chosen again
    choose_again_account_ids: list[uuid.UUID]

    # True when the request couldn't list the connection's bank accounts, so both lists are empty
    # and the accounts are sorted out once a sync lists them
    accounts_pending: bool


class FinishBankAuthorizationResponse(BaseModel):
    """What the bank's return did: added a connection, reconnected one, or added nothing"""

    outcome: Literal["connected", "reconnected", "cancelled"]

    # The account whose link flow started the sign-in, null for one started from settings
    return_account_id: uuid.UUID | None
    connection: BankConnectionResponse | None
    reconnection: ReconnectBankConnectionResponse | None


class CredentialFieldResponse(BaseModel):
    """One field of a provider's connect form"""

    # The name its value is sent under, in the claim's credentials
    key: str
    label: str
    placeholder: str

    # The longest value the field takes. The claim also refuses a longer one
    max_length: int

    # The extension of the file the provider hands out holding the value, such as ".pem", for a field
    # the form masks and fills from that file dropped onto it. Null for a field that only takes text
    file_extension: str | None = None

    # Whether the form shows dots in place of the value as it is typed. False only for a plain detail
    # the user needs to read back, such as a bank's country
    masked: bool = True


class BankProviderResponse(BaseModel):
    """A bank provider the deployment enables"""

    id: str
    name: str

    # Where the user manages the bank logins the provider reaches
    site: str

    # One sentence on what connecting it reaches
    description: str

    # Whether the provider is marked as in beta where the user chooses one
    in_beta: bool

    # The fields the user fills in to connect, in order, and the steps to get what they take, each a
    # sentence. The connect form draws whatever is listed
    credential_fields: list[CredentialFieldResponse]
    connect_steps: list[str]
    connects_from: ConnectsFrom

    # True when the user connects by signing in at their bank and returning, so the form starts that
    # sign-in instead of pasting a credential
    authorizes_at_bank: bool = False

    # Whether new connections may be made. Existing connections keep working when it is withdrawn
    offered: bool

    # False when the provider can't say how much history it holds for an account
    advertises_history: bool

    # How many institutions the user may link through it across their connections, null for no limit
    institution_limit: int | None

    # The institutions with a linked bank account, each counted once toward the limit
    institutions_in_use: list[str]


class BankProvidersResponse(BaseModel):
    """The providers on offer, and whether the user can link bank accounts now"""

    # The single "may this user link bank accounts?" check
    may_link: bool

    # Whether the account needs two-factor sign-in before it may use bank sync. Providers are still
    # listed, so the page can say why and offer the way to set it up. With connections, bank sync is paused
    two_factor_required: bool = False

    # The types of account a bank account can be linked to. An account of any other type is held off with a reason
    linkable_account_types: list[AccountType]

    # False once the worker hasn't scanned for due work in 15 minutes, so no sync or import would run
    sync_running: bool

    # Whether any item waits for the user's review, a row of an imported file included. A user with no link
    # and no provider on offer still reads the review list while one does
    has_waiting_items: bool = False
    providers: list[BankProviderResponse]


class BankImportRangeResponse(BaseModel):
    """Which days an import into one account may cover, every date a calendar day in the user's profile timezone"""

    # The provider's limit and today
    earliest_allowed: date
    latest_allowed: date

    # The day after the latest ledger transaction dated today or earlier, null for an account with none
    ledger_floor: date | None

    # The first day the provider's history limit allows
    provider_limit_date: date
    provider_history_months: int

    # How many of the account's own transactions are dated after today. Once linked, the bank supplies those days
    later_transactions: int


class DiscoveredBankAccountResponse(BaseModel):
    """A bank account a connection lists, described for the account being linked"""

    external_id: str
    name: str
    institution_name: str

    # The ISO 4217 code, or the provider's own currency exactly as sent
    currency: str

    # In minor units of the bank account's currency, null when the bank gave no usable balance
    balance: int | None

    # When the provider gives the balance as of
    balance_date: datetime | None
    linkable: bool

    # Why it can't be linked to the account, as a code and as the sentence the list shows
    unavailable_reason: UnavailableReason | None
    unavailable_message: str | None


class DiscoveredBankAccountsResponse(BaseModel):
    """A connection's bank accounts for the account being linked, unavailable ones included"""

    accounts: list[DiscoveredBankAccountResponse]

    # True while a discovery is queued or running, after which the list can change
    discovery_pending: bool


class LinkBankAccountRequest(RequestModel):
    """A bank account on one of the user's connections to link, and where its import starts"""

    connection_id: uuid.UUID
    external_account_id: str = Field(max_length=MAX_EXTERNAL_ACCOUNT_ID_LENGTH)

    # Calendar days in the user's profile timezone, inside the account's import range. Without an end
    # date, or with today, the import runs from the start to today. An earlier end date imports the
    # start through the end date as a date range, and syncing picks up from today, so the days
    # between them stay as the ledger has them. The window comes first, so a day outside it is
    # refused on its field before the account's range is looked at
    start_date: WindowDate
    end_date: WindowDate | None = None


class SetUpBankAccountResponse(BaseModel):
    """A bank account no account follows yet, as the table that sets up accounts lists it"""

    external_id: str
    name: str
    institution_name: str

    # The ISO 4217 code, or the provider's own currency exactly as sent
    currency: str

    # True for a currency of the provider's own. No account can take it
    custom_currency: bool

    # In minor units of the bank account's currency, signed as the bank sent it, null when it gave no usable balance
    balance: int | None

    # Why no new account can be made for it, since its currency is one the user can't add, or null
    create_refusal: str | None

    # The accounts that could take it, decided by the bank-linking eligibility check
    eligible_account_ids: list[uuid.UUID]


class AccountSetupResponse(BaseModel):
    """The bank accounts on a connection that no account follows yet, and the days their import may start on"""

    bank_accounts: list[SetUpBankAccountResponse]

    # The first and last day the import may start on, in the user's profile timezone
    earliest_start_date: date
    latest_start_date: date

    # The date of the latest transaction dated today or earlier, by account, for the accounts that
    # could be linked and have one. When it is on or after the start chosen, the account's import
    # starts the day after it instead, or today when it is from today
    latest_transaction_dates: dict[uuid.UUID, date]

    # The accounts that could be linked and hold the user's own transactions dated after today. Once
    # linked, the bank supplies those days too
    accounts_with_later_transactions: list[uuid.UUID]

    # True while a discovery is queued or running, after which the list can change
    discovery_pending: bool

    # False until the provider has listed the connection's bank accounts once
    discovered: bool


class NewAccountFromBank(RequestModel):
    """An account to create for a bank account, in the bank account's currency"""

    name: TrimmedName = Field(min_length=1, max_length=256)
    account_type: AccountType


class SetUpAccountRequest(RequestModel):
    """What to do with one bank account: link it to an account the user has, or create one for it"""

    external_account_id: str = Field(max_length=MAX_EXTERNAL_ACCOUNT_ID_LENGTH)
    account_id: uuid.UUID | None = None
    create: NewAccountFromBank | None = None

    @model_validator(mode="after")
    def _require_one_answer(self) -> Self:
        """Refuse a bank account given both an account and a new one, or neither"""
        if (self.account_id is None) == (self.create is None):
            raise ValueError("Each bank account takes either an existing account or a new one")
        return self


class SetUpAccountsRequest(RequestModel):
    """The bank accounts to set up in one save, and the day the imports start on"""

    # A calendar day in the user's profile timezone, from the provider's history limit through today.
    # An account with transactions on or after that day starts after its latest one instead
    start_date: WindowDate
    accounts: list[SetUpAccountRequest] = Field(min_length=1, max_length=MAX_SET_UP_ACCOUNTS)

    @model_validator(mode="after")
    def _refuse_repeats(self) -> Self:
        """Refuse a bank account or an account named twice, since each feeds or follows only one"""
        external_ids = [row.external_account_id for row in self.accounts]
        account_ids = [row.account_id for row in self.accounts if row.account_id is not None]
        if len(set(external_ids)) < len(external_ids) or len(set(account_ids)) < len(account_ids):
            raise ValueError("Each account and bank account can be used once")
        return self


class ImportBankRangeRequest(RequestModel):
    """The days a linked account imports from its bank as a date range, both included, in the user's profile timezone"""

    first_day: WindowDate
    last_day: WindowDate

    # Whether items dismissed before, dated inside the range, wait for review again
    restores_dismissed: bool = False


class BankAccountLinkResponse(BaseModel):
    """An account's link to a bank account"""

    account_id: uuid.UUID
    connection_id: uuid.UUID
    provider: str

    # The provider's name, the one its connection stored once the provider is no longer installed,
    # and the site where its bank logins are managed, None once it is no longer installed
    provider_name: str
    provider_site: str | None

    # False once the provider is no longer installed on this server, when the link syncs nothing
    provider_available: bool
    external_account_id: str
    external_account_name: str
    institution_name: str
    import_start: date
    linked_at: datetime


class BankImportProgressResponse(BaseModel):
    """How far a link's import has got. An import runs to today whatever the review backlog"""

    kind: BankImportKind

    state: BankImportState
    requested_start: date

    # The windows a fetch of the days from the requested start through today, or through a date range
    # import's last day, splits into, and how many of them are stored
    windows_total: int
    windows_done: int

    # Bank transactions received for the account since the import began, or for a date range import
    # those dated inside it that wait for review
    items_found: int

    # The earliest booked date the provider returned, None until one arrives
    earliest_returned_date: date | None


class BankRangeImportResponse(BaseModel):
    """A date range import still running on a link, its days in the user's profile timezone"""

    first_day: date
    last_day: date

    # The first day not yet stored
    next_day: date
    restores_dismissed: bool


class BankSyncFailureResponse(BaseModel):
    """A link's last attempt, the one that failed"""

    at: datetime
    reason: str


class BankSyncStatusResponse(BaseModel):
    """A live link's sync state, with the facts its Sync details and notices word"""

    state: BankSyncState

    # Kept through failed attempts, None until the link first syncs
    last_success_at: datetime | None

    # The last attempt only when it failed, since a successful one is the last success
    last_failure: BankSyncFailureResponse | None

    # What the provider said about the bank login while the state is bank_signin_needed, quoted under its
    # name. None in any other state, and where it sent no message
    signin_needed_message: str | None

    # When the next sync or retry runs, or for an import waiting on the request budget, when a request
    # frees up for its next part. None while the link is due at once, as while its import catches up,
    # and after a rejected credential, since that stops its sync until a reconnect. A bank sign-in keeps
    # the daily time the app checks again at
    next_attempt_at: datetime | None

    # The next sync is due before the connection's request budget frees a request, so it waits for one
    waiting_on_budget: bool

    # Whether the provider's word that its quota is spent, rather than the connection's own limit over
    # the last 24 hours, holds the connection's next request back
    held_by_provider: bool

    # A worker is syncing the link. The state shows as syncing unless a state outranks it, such
    # as a bank sign-in
    sync_running: bool

    # The user asked to sync the link now, the sync is due and no worker has started it yet, so the
    # state is still the one before it. A sync waiting for the request budget isn't due until a
    # request frees up
    sync_requested: bool

    # When the link's queued import starts, while it waits for the user's other accounts to be linked
    # and join it. The user can start it sooner. None once a worker may start it, and while the
    # import waits on the request budget or a failed attempt instead
    import_starts_at: datetime | None

    # New items awaiting their first review, and whether they hold the sync or warn that they soon
    # will, as the review block says too. Neither while only the user can restart the sync
    waiting_new_count: int
    paused: bool
    review_warning: bool


class BankHistoryReminderResponse(BaseModel):
    """The reminder an import or catch-up raises when it returns less history than it asked for

    Unverified, since a quiet account can simply have had no activity early on
    """

    # The first day the import or catch-up asked from
    requested_start: date

    # The earliest booked date it got, more than a week after the requested start, or None when it
    # got none
    earliest_returned: date | None


class BankLinkResponse(BankAccountLinkResponse):
    """A live link with its import and sync status, as the account's page and the list of links show it"""

    # Choose account while the provider lists the bank account differently, until the user chooses it again
    state: Literal[BankLinkState.ACTIVE, BankLinkState.CHOOSE_ACCOUNT]

    # Sent as "import" because Python keeps that as a keyword. None while the link shows no import's
    # progress: no import runs, it waits for its bank account to be chosen again, or it catches up
    # after a reconnect
    import_progress: BankImportProgressResponse | None = Field(serialization_alias="import")
    sync: BankSyncStatusResponse

    # The last import or catch-up that fell short, None when none did or the user dismissed it, or
    # when it got nothing and a later sync has since brought booked history from the day it asked from
    history_reminder: BankHistoryReminderResponse | None

    # The latest day kept though it brought back as many transactions as the provider sends at once,
    # so some of that day's may be missing. None when no day did or the user dismissed it
    cut_off_day: date | None

    # Whether the user said this bank gives what a credit card owes as a positive balance, so the
    # balance comparison reads it with the opposite sign
    bank_reports_owed_as_positive: bool

    # The date range import still running, None when none is
    range_import: BankRangeImportResponse | None

    # Why the last date range import stopped short or left days out, None when it brought in every day
    range_outcome: str | None


class DismissHistoryReminderRequest(RequestModel):
    """The history reminder the user dismissed, as it showed, so a newer one raised meanwhile stays"""

    # The dates a dismissal sends back are the ones the server showed, compared with what the link
    # holds and never walked or stored, so they take no window: a day the bank returned outside it
    # must still be dismissible
    requested_start: date
    earliest_returned: date | None


class DismissCutOffDayRequest(RequestModel):
    """The day whose reminder the user dismissed, so a later day raised meanwhile stays"""

    day: date


class UpdateBankLinkRequest(RequestModel):
    """What the user sets on a live link after linking"""

    # Never null, so a body that leaves it out or sends null is refused
    bank_reports_owed_as_positive: bool


class PreviousBankLinkResponse(BaseModel):
    """What an account was last linked to, kept after unlinking"""

    provider_name: str
    external_account_id: str
    external_account_name: str
    institution_name: str
    unlinked_at: datetime


class BankBalanceResponse(BaseModel):
    """The bank's balance for a linked account beside the ledger's at the end of the bank's balance date

    Information only: a difference never adjusts the ledger or changes a total
    """

    # The bank's balance in the account currency's minor units, in the sign the ledger keeps: as the
    # bank sent it, or the opposite when the link reads its bank's balance the other way round. None
    # when it can't be read exactly in that currency. It then shows as unavailable and isn't compared
    amount: int | None

    # Read-only, in minor units as the bank sent it, since it isn't an amount owed, and None when the
    # bank gives none or it can't be read exactly
    available: int | None

    # Whether the bank gave an available balance that can't be read exactly in the account's
    # currency. It shows as unavailable rather than being left out like one the bank never gives
    available_unreadable: bool

    # The moment the bank gives the balance as of
    balance_date: datetime

    # The account's balance in minor units at the end of the balance date's day in the owner's profile
    # timezone, so transactions dated later, future-dated ones included, are left out
    ledger_balance: int

    # The ledger against the bank, ledger minus bank, in minor units, None while amount is
    difference: int | None


class BalanceMatchResponse(BaseModel):
    """The offer to record the gap between the bank's balance and the ledger's as a balance adjustment

    It leaves out what the items still waiting for review would change. The bank's balance
    already holds that
    """

    # The bank's balance minus the ledger's and waiting_amount, in minor units signed as the ledger
    # keeps them. That closes the balances' difference once the items waiting are approved
    amount: int

    # How much approving the items waiting as the bank sent them would move the ledger by the bank's
    # balance date, in signed minor units, zero when nothing waits or nothing it changes is dated by then
    waiting_amount: int

    # The day before the import start, the latest day the bank doesn't supply
    adjustment_date: date


class RecordBalanceMatchRequest(RequestModel):
    """The balance match to record, named by the amount the user was shown, which is the amount recorded"""

    # Signed minor units, as the ledger keeps them, so a second submission or a tab showing an older
    # offer is refused once the offer has moved
    offered_amount: SignedMinorUnits


class ConnectionBalanceMatchResponse(BaseModel):
    """One account linked through a connection whose balance differs from its bank's, or can't be compared yet

    Every amount is in minor units, signed as the ledger keeps it
    """

    account_id: uuid.UUID

    # The bank's balance and when it is as of, null when the bank gave no usable one
    bank_balance: int | None
    balance_date: datetime | None

    # The account's balance at the end of the bank's balance date
    ledger_balance: int | None

    # How much approving the items waiting would move it, null when one has an amount that can't be read
    waiting_amount: int | None

    # The adjustment offered, never zero, and the day it is recorded on. Null while blocked_reason says why none is
    amount: int | None
    adjustment_date: date
    blocked_reason: Literal["read_only", "importing", "no_bank_balance", "unreadable_amount"] | None

    # True for a credit card whose bank balance is positive, until the user says whether that is what
    # they owe or a credit. The amounts read it as a credit
    owed_sign_unanswered: bool


class ConnectionBalanceMatchRequest(RequestModel):
    """One account's balance match to record, named by the amount the user was shown"""

    account_id: uuid.UUID

    # Signed minor units, as the ledger keeps them. Zero when a card's answer alone closes the difference
    offered_amount: SignedMinorUnits

    # For a credit card, whether its bank gives what is owed as a positive balance. Kept as it is when null
    bank_reports_owed_as_positive: bool | None = None


class RecordConnectionBalanceMatchesRequest(RequestModel):
    """The balance matches to record in one save"""

    matches: list[ConnectionBalanceMatchRequest] = Field(min_length=1, max_length=MAX_SET_UP_ACCOUNTS)

    @model_validator(mode="after")
    def _refuse_repeats(self) -> Self:
        """Refuse an account named twice, since each takes one adjustment"""
        if len({match.account_id for match in self.matches}) < len(self.matches):
            raise ValueError("Each account can be matched once")
        return self


class AccountBankStatusResponse(BaseModel):
    """An account's live link to a bank account, or what it was last linked to when it has none"""

    account_id: uuid.UUID
    link: BankLinkResponse | None
    previous_link: PreviousBankLinkResponse | None

    # Only for a live link that has synced and follows its bank account as the provider lists it
    balance: BankBalanceResponse | None

    # Only while the balances compare and differ once the items waiting are approved, and no import runs
    balance_match: BalanceMatchResponse | None


class UnlinkResponse(BaseModel):
    """The accounts an unlink or a disconnect stopped syncing"""

    unlinked_account_ids: list[uuid.UUID]


class BankValues(BaseModel):
    """The values a bank supplied for one booked transaction"""

    date: date

    # Signed minor units, money out negative. Null when the bank sent more decimal places than the
    # currency holds. It is never rounded: raw_amount then holds the amount exactly as sent
    amount: int | None
    raw_amount: str | None
    description: str

    # The provider's own note about the payment, never a merchant's name standing in for one. Null
    # when it sent none
    note: str | None

    # The merchant the provider names, never the bank's text standing in for one. Null
    # when it named none
    merchant: str | None


class BankPendingTransactionResponse(BaseModel):
    """A transaction the bank hasn't posted yet, shown for awareness and never in the ledger, review or any total"""

    id: uuid.UUID
    account_id: uuid.UUID
    date: date

    # Signed minor units in the account's currency, money out negative. Null when the bank sent more
    # decimal places than the currency holds. It is never rounded: raw_amount then holds the
    # amount exactly as sent
    amount: int | None
    raw_amount: str | None
    description: str

    # When the request that brought it was sent. An account that can't sync keeps its earlier items,
    # so this says how old they are
    observed_at: datetime


class BankHoldResponse(BaseModel):
    """A booked bank record of no amount, listed for awareness and never in the ledger, review or any total"""

    id: uuid.UUID
    account_id: uuid.UUID
    provider: str
    provider_name: str
    date: date
    description: str

    # The provider's own note about the record, never a merchant's name standing in for one. Null when
    # it sent none
    note: str | None

    # The merchant the provider names, never the bank's text standing in for one. Null when it named none
    merchant: str | None

    # When the request that brought it was sent
    observed_at: datetime


class TransactionBankSource(BaseModel):
    """Where a bank-imported ledger transaction came from, readable after unlinking or disconnecting"""

    provider: str
    provider_name: str

    # The latest values the bank supplied
    bank_values: BankValues

    # When the app received the bank's record of the transaction
    received_at: datetime

    # The fields whose ledger value differs from the bank value it was last aligned with
    edited_fields: list[EditableBankField]

    # The waiting correction or removal about this transaction, if any
    review_item_id: uuid.UUID | None
