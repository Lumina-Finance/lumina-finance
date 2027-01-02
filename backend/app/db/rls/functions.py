"""Row-level security helper functions

Each helper that reads tables is SECURITY DEFINER so it runs as the migrator and
bypasses RLS, which both lets the policies see real membership and stops a policy that
queries a table from recursing into that table's own policy. Every helper is paired
with the signature needed to drop it, so adding one is a single edit and revoking can
never leave a function behind

A helper whose argument list changes is a new function rather than a replacement, so the
signature it used to have is retired through the obsolete list below and dropped by both
the apply and the revoke path
"""

from typing import NamedTuple

from sqlalchemy import Connection, text

from app.config.imports import ABANDONED_RUN_AGE, IMPORT_UNDO_WINDOW
from app.config.profile_deletion import DELETION_REMINDER_LEAD
from app.models.bank_connection import FRESH_DISCOVERY_AGE
from app.models.bank_sync_job import CLAIM_RANK
from app.models.bank_transaction import DECISION_COLUMNS, OBSERVATION_COLUMNS

# Schema-qualified helper names, the single source reused by the policies and the
# application call sites so a rename is one edit rather than a search across files
CURRENT_USER_ID = "public.current_user_id"
IS_GROUP_ADMIN = "public.is_group_admin"
CAN_ACCESS_ACCOUNT = "public.can_access_account"
CAN_ACCESS_GROUP = "public.can_access_group"
CAN_ACCESS_BASE_BUDGET = "public.can_access_base_budget"
ADMINISTERED_GROUP_IDS = "public.administered_group_ids"
ACCESSIBLE_GROUP_IDS = "public.accessible_group_ids"
ACCESSIBLE_ACCOUNT_IDS = "public.accessible_account_ids"
ACCESSIBLE_BASE_BUDGET_IDS = "public.accessible_base_budget_ids"
WRITABLE_ACCOUNT_IDS = "public.writable_account_ids"
WRITABLE_BASE_BUDGET_IDS = "public.writable_base_budget_ids"
KEEPS_TRANSACTION_IN = "public.keeps_transaction_in"
KEEPS_TAX_ADVANTAGED_CATEGORY = "public.keeps_tax_advantaged_category"
CHANGES_ONLY_BUDGET_NAME = "public.changes_only_budget_name"
ADDS_NEXT_PERIOD = "public.adds_next_period"
FIND_LOGIN_USER = "public.find_login_user"
FIND_LOGIN_ACCOUNT = "public.find_login_account"
USER_TZ = "public.user_tz"
BUMP_GROUP_MEMBER_CACHE = "public.bump_group_member_cache"
MARK_ACCOUNTS_CHANGED = "public.mark_accounts_changed"
MARK_BASE_BUDGETS_CHANGED = "public.mark_base_budgets_changed"
LIVE_BANK_LINKS = "public.live_bank_links"
BANK_IMPORTED_TRANSACTION_IDS = "public.bank_imported_transaction_ids"
LOCK_BANK_IMPORTS = "public.lock_bank_imports"
RELEASE_BANK_IMPORTS = "public.release_bank_imports"
BUDGET_SPEND_ROWS = "public.budget_spend_rows"
PRUNE_EXPIRED_IMPORT_RUNS = "public.prune_expired_import_runs"
CLAIM_BANK_SYNC_JOBS = "public.claim_bank_sync_jobs"
LIST_DUE_BANK_CONNECTIONS = "public.list_due_bank_connections"
RECORD_BANK_SYNC_SCAN = "public.record_bank_sync_scan"
PRUNE_FINISHED_BANK_SYNC_JOBS = "public.prune_finished_bank_sync_jobs"
PRUNE_EXPIRED_BANK_AUTHORIZATIONS = "public.prune_expired_bank_authorizations"
MIGRATION_REVISIONS = "public.migration_revisions"
ROTATE_SAVED_COPY_KEY = "public.rotate_saved_copy_key"
LIST_PROFILES_TO_DELETE = "public.list_profiles_to_delete"
LIST_USERS = "public.list_users"
LIST_PROFILES_TO_REMIND = "public.list_profiles_to_remind"

# The worker functions see across users. Only the worker, connecting with no request
# identity, may do that. Refusing a call made under an identity keeps a request from reaching them
_REFUSE_UNDER_A_REQUEST_IDENTITY = f"""
        IF {CURRENT_USER_ID}() IS NOT NULL THEN
            RAISE EXCEPTION 'Only the bank sync worker may call this'
                USING ERRCODE = 'insufficient_privilege';
        END IF;"""

# A claimed job's kind ranked in claim order, from the job model's ranking. The merge of new work into a
# queued job ranks by the model in Python, and the claim function holds this copy, so a change to the
# ranking reaches a database only through a migration that recreates the helpers
_CLAIM_RANK_OF_KIND = "CASE j.kind " + " ".join(f"WHEN '{kind}' THEN {rank}" for kind, rank in CLAIM_RANK.items()) + " END"

# The connection model's age at which a listing is no longer fresh, as an interval. The link flow
# compares against the model in Python, and the due scan function holds this copy, so a change to the
# age reaches a database only through a migration that recreates the helpers
_FRESH_DISCOVERY_AGE = f"interval '{int(FRESH_DISCOVERY_AGE.total_seconds())} seconds'"

# Everything a dismissed bank transaction loses, from the record's model
_CLEAR_DISMISSED_COLUMNS = ", ".join(f"{column} = NULL" for column in (*OBSERVATION_COLUMNS, *DECISION_COLUMNS))

# How long a claimed job holds its claim before another run may take it. The worker's job time limit is
# set well inside it, so a job is stopped before a later attempt could claim it. Copied into the claim
# function, so a change reaches a database only through a migration that recreates the helpers
_JOB_LEASE = "interval '10 minutes'"

# How long a finished job row is kept before the expired-record cleanup deletes it, the retention the
# design sets for job rows. Copied into the function that prunes them, so a change reaches a database
# only through a migration that recreates the helpers
_FINISHED_JOB_RETENTION = "interval '30 days'"

# How long before its due time a waiting profile's owner is reminded of the deletion, from the profile
# deletion settings. Copied into the function that lists the reminders due, so a change reaches a
# database only through a migration that recreates the helpers
_DELETION_REMINDER_LEAD = f"interval '{int(DELETION_REMINDER_LEAD.total_seconds())} seconds'"


def _owner_not_marked(alias: str) -> str:
    """Return the SQL test that the owner of a row under this alias has no deletion mark

    A marked profile's bank connections neither sync nor claim jobs, since the deletion may be waiting or
    under way. The test is on the owner column of the table the function reads, under its alias
    """
    return f"""NOT EXISTS (
                SELECT 1 FROM public.users marked WHERE marked.id = {alias}.owner_id AND marked.deletion_requested_at IS NOT NULL
            )"""


# Signatures the app no longer creates, dropped wherever the helpers are applied or revoked.
# bump_user_cache stamped whatever user id it was given, and the app role can execute every
# function in the schema, so leaving it on an already-provisioned database would keep any
# authenticated user able to invalidate any other user's cache
_OBSOLETE_SIGNATURES: tuple[str, ...] = (
    "public.bump_user_cache(uuid)",
    f"{BUDGET_SPEND_ROWS}(uuid[])",
    "public.manageable_account_ids()",
    "public.manageable_base_budget_ids()",
)


class _Helper(NamedTuple):
    """A helper's creation statement paired with the signature used to drop it"""

    create_sql: str

    # Schema-qualified name and argument types, e.g. public.user_tz(uuid)
    drop_signature: str


def _mark_changed_helper(name: str, table: str, permissions: str, record_id: str) -> _Helper:
    """Return the helper recording a change to some records for their owners and the groups they are shared through

    Someone changing a record shared with them can write neither its owner's marker nor that of another group it
    is shared through, so this runs past row-level security. It first refuses a record the caller may not change,
    or anyone holding its id could stamp other people's markers. Markers are written in id order, so two changes
    at once wait for each other rather than deadlock. An owner never learns the session of someone else who made
    the change. Written in plpgsql so a refused call raises
    """
    # Built only from this module's own names, never user input
    return _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {name}(p_ids uuid[], p_session_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    BEGIN
        IF EXISTS (
            SELECT 1 FROM unnest(p_ids) wanted(id)
            WHERE NOT EXISTS (
                SELECT 1 FROM public.{table} r WHERE r.id = wanted.id AND r.owner_id = {CURRENT_USER_ID}()
            ) AND NOT EXISTS (
                SELECT 1 FROM public.{permissions} p
                WHERE p.{record_id} = wanted.id AND p.user_id = {CURRENT_USER_ID}() AND p.level = 'WRITE'
            )
        ) THEN
            RAISE EXCEPTION 'Not authorized to record a change to this record'
                USING ERRCODE = 'insufficient_privilege';
        END IF;

        INSERT INTO public.user_cache_states (user_id, changed_at, last_changed_session_id)
        SELECT owners.owner_id, clock_timestamp(), CASE WHEN owners.owner_id = {CURRENT_USER_ID}() THEN p_session_id END
        FROM (SELECT DISTINCT r.owner_id FROM public.{table} r WHERE r.id = ANY(p_ids) ORDER BY r.owner_id) owners
        ON CONFLICT (user_id) DO UPDATE
        SET changed_at = clock_timestamp(), last_changed_session_id = EXCLUDED.last_changed_session_id;

        INSERT INTO public.group_cache_states (group_id, changed_at, last_changed_session_id)
        SELECT shared.group_id, clock_timestamp(), p_session_id
        FROM (SELECT DISTINCT p.group_id FROM public.{permissions} p WHERE p.{record_id} = ANY(p_ids) ORDER BY p.group_id) shared
        ON CONFLICT (group_id) DO UPDATE SET changed_at = clock_timestamp(), last_changed_session_id = p_session_id;
    END
    $$
    """,
        f"{name}(uuid[], uuid)",
    )


_HELPERS: tuple[_Helper, ...] = (
    # Read the per-request user identity the app sets, or NULL when it is unset so
    # unauthenticated and maintenance connections simply match no rows
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {CURRENT_USER_ID}() RETURNS uuid
    LANGUAGE sql STABLE SET search_path = '' AS $$
        SELECT nullif(current_setting('app.current_user_id', true), '')::uuid
    $$
    """,
        f"{CURRENT_USER_ID}()",
    ),
    # Whether the current user is an admin of a group, used by the access helpers. Policies test
    # administered_group_ids instead, so a creator passes on its own group id
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {IS_GROUP_ADMIN}(p_group_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT EXISTS (
            SELECT 1 FROM public.group_members gm
            WHERE gm.group_id = p_group_id AND gm.user_id = {CURRENT_USER_ID}() AND gm.is_admin
        )
    $$
    """,
        f"{IS_GROUP_ADMIN}(uuid)",
    ),
    # An account is visible to its owner and to anyone the owner gave a permission on it
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {CAN_ACCESS_ACCOUNT}(p_account_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT EXISTS (
            SELECT 1 FROM public.accounts a WHERE a.id = p_account_id AND (
                a.owner_id = {CURRENT_USER_ID}()
                OR EXISTS (
                    SELECT 1 FROM public.account_permissions ap
                    WHERE ap.account_id = a.id AND ap.user_id = {CURRENT_USER_ID}()
                )
            )
        )
    $$
    """,
        f"{CAN_ACCESS_ACCOUNT}(uuid)",
    ),
    # A group is visible to its owner and to any member
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {CAN_ACCESS_GROUP}(p_group_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT EXISTS (
            SELECT 1 FROM public.groups g WHERE g.id = p_group_id AND (
                g.owner_id = {CURRENT_USER_ID}()
                OR EXISTS (
                    SELECT 1 FROM public.group_members gm
                    WHERE gm.group_id = g.id AND gm.user_id = {CURRENT_USER_ID}()
                )
            )
        )
    $$
    """,
        f"{CAN_ACCESS_GROUP}(uuid)",
    ),
    # A base budget is visible to its owner and to anyone the owner gave a permission on it
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {CAN_ACCESS_BASE_BUDGET}(p_base_budget_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT EXISTS (
            SELECT 1 FROM public.base_budgets b WHERE b.id = p_base_budget_id AND (
                b.owner_id = {CURRENT_USER_ID}()
                OR EXISTS (
                    SELECT 1 FROM public.budget_permissions bp
                    WHERE bp.base_budget_id = b.id AND bp.user_id = {CURRENT_USER_ID}()
                )
            )
        )
    $$
    """,
        f"{CAN_ACCESS_BASE_BUDGET}(uuid)",
    ),
    # The sets the access helpers above answer row by row, worked out once for the current user.
    # A read rule calling a helper per row has no key to narrow by, so it checks every user's rows.
    # One testing membership in a set can use an index and reads only the caller's. Each set is a
    # union of indexed lookups and grants exactly what its row helper grants. The account set also
    # matches accessible_account_ids_subquery in the transaction services
    #
    # The groups the current user administers
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {ADMINISTERED_GROUP_IDS}() RETURNS uuid[]
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT coalesce(array_agg(gm.group_id), '{{}}') FROM public.group_members gm
        WHERE gm.user_id = {CURRENT_USER_ID}() AND gm.is_admin
    $$
    """,
        f"{ADMINISTERED_GROUP_IDS}()",
    ),
    # The groups the current user owns or belongs to, as can_access_group
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {ACCESSIBLE_GROUP_IDS}() RETURNS uuid[]
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT coalesce(array_agg(visible.id), '{{}}') FROM (
            SELECT g.id FROM public.groups g WHERE g.owner_id = {CURRENT_USER_ID}()
            UNION
            SELECT gm.group_id FROM public.group_members gm WHERE gm.user_id = {CURRENT_USER_ID}()
        ) visible
    $$
    """,
        f"{ACCESSIBLE_GROUP_IDS}()",
    ),
    # The accounts the current user owns or holds a permission on, as can_access_account
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {ACCESSIBLE_ACCOUNT_IDS}() RETURNS uuid[]
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT coalesce(array_agg(visible.id), '{{}}') FROM (
            SELECT a.id FROM public.accounts a WHERE a.owner_id = {CURRENT_USER_ID}()
            UNION
            SELECT ap.account_id FROM public.account_permissions ap WHERE ap.user_id = {CURRENT_USER_ID}()
        ) visible
    $$
    """,
        f"{ACCESSIBLE_ACCOUNT_IDS}()",
    ),
    # The base budgets the current user owns or holds a permission on, as can_access_base_budget
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {ACCESSIBLE_BASE_BUDGET_IDS}() RETURNS uuid[]
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT coalesce(array_agg(visible.id), '{{}}') FROM (
            SELECT b.id FROM public.base_budgets b WHERE b.owner_id = {CURRENT_USER_ID}()
            UNION
            SELECT bp.base_budget_id FROM public.budget_permissions bp WHERE bp.user_id = {CURRENT_USER_ID}()
        ) visible
    $$
    """,
        f"{ACCESSIBLE_BASE_BUDGET_IDS}()",
    ),
    # The sets the write rules test: what the current user owns or was given write access to, as
    # check_account_access and check_base_budget_access decide. Only an owner deletes or shares one
    #
    # The accounts the current user may change, with their transactions
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {WRITABLE_ACCOUNT_IDS}() RETURNS uuid[]
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT coalesce(array_agg(writable.id), '{{}}') FROM (
            SELECT a.id FROM public.accounts a WHERE a.owner_id = {CURRENT_USER_ID}()
            UNION
            SELECT ap.account_id FROM public.account_permissions ap WHERE ap.user_id = {CURRENT_USER_ID}() AND ap.level = 'WRITE'
        ) writable
    $$
    """,
        f"{WRITABLE_ACCOUNT_IDS}()",
    ),
    # The base budgets whose name and limits the current user may change. What a budget counts is its owner's alone
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {WRITABLE_BASE_BUDGET_IDS}() RETURNS uuid[]
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT coalesce(array_agg(writable.id), '{{}}') FROM (
            SELECT b.id FROM public.base_budgets b WHERE b.owner_id = {CURRENT_USER_ID}()
            UNION
            SELECT bp.base_budget_id FROM public.budget_permissions bp WHERE bp.user_id = {CURRENT_USER_ID}() AND bp.level = 'WRITE'
        ) writable
    $$
    """,
        f"{WRITABLE_BASE_BUDGET_IDS}()",
    ),
    # Whether an update leaves a transaction on one of the given accounts and found it on one. A write rule
    # sees only the row as changed, so testing that alone would let a transaction be moved out of an
    # account the user can only read. The stored row is found by id, so this holds only while no update
    # may change an id. The rule passes the set, so it is worked out once a statement. The answer tells a
    # caller nothing without both random ids
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {KEEPS_TRANSACTION_IN}(p_transaction_id uuid, p_account_id uuid, p_account_ids uuid[]) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT p_account_id = ANY(p_account_ids)
            AND EXISTS (SELECT 1 FROM public.transactions t WHERE t.id = p_transaction_id AND t.account_id = ANY(p_account_ids))
    $$
    """,
        f"{KEEPS_TRANSACTION_IN}(uuid, uuid, uuid[])",
    ),
    # Whether an update of an account is its owner's or leaves its tax-advantaged category as it was. A
    # category counts every account linked to it and isn't shared with an account, so nobody else may
    # change what it counts. The stored row is found by id, as above
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {KEEPS_TAX_ADVANTAGED_CATEGORY}(p_account_id uuid, p_category_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT EXISTS (
            SELECT 1 FROM public.accounts a
            WHERE a.id = p_account_id
                AND (a.owner_id = {CURRENT_USER_ID}() OR a.tax_advantaged_category_id IS NOT DISTINCT FROM p_category_id)
        )
    $$
    """,
        f"{KEEPS_TAX_ADVANTAGED_CATEGORY}(uuid, uuid)",
    ),
    # Whether an update of a base budget is its owner's or leaves everything but the name as it was. A
    # budget shows spending from accounts only its owner may open, so its schedule and whether it is
    # archived decide how much of that spending other people see. The whole row is compared, so a column
    # added later is the owner's too. The stored row is found by id, as above
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {CHANGES_ONLY_BUDGET_NAME}(p_base_budget_id uuid, p_changed jsonb) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT EXISTS (
            SELECT 1 FROM public.base_budgets b
            WHERE b.id = p_base_budget_id
                AND (b.owner_id = {CURRENT_USER_ID}() OR to_jsonb(b) - 'name' = p_changed - 'name')
        )
    $$
    """,
        f"{CHANGES_ONLY_BUDGET_NAME}(uuid, jsonb)",
    ),
    # Whether a new period is the next one a repeating budget's own schedule makes due, starting the day after
    # its newest ends and lasting as long as its owner set. Someone with write access adds only that one, since
    # any other dates would show them spending the owner never chose to. The end matches compute_period_end in
    # Python. The day it starts has to have come for the owner, so nobody further ahead opens it early
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {ADDS_NEXT_PERIOD}(p_base_budget_id uuid, p_start date, p_end date) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT EXISTS (
            SELECT 1 FROM public.base_budgets b
            JOIN public.users budget_owner ON budget_owner.id = b.owner_id
            CROSS JOIN LATERAL (
                SELECT date_trunc('month', p_start::timestamp)
                    + make_interval(months => b.instance_length * CASE b.recurrence_freq WHEN 'YEARLY' THEN 12 ELSE 1 END) AS month
            ) following
            WHERE b.id = p_base_budget_id AND b.recurs AND NOT b.is_archived
                AND p_start = (SELECT max(p.period_end) + 1 FROM public.budgets p WHERE p.base_budget_id = b.id)
                AND p_start <= (now() AT TIME ZONE budget_owner.tz)::date
                AND p_end + 1 = CASE b.recurrence_freq
                    WHEN 'WEEKLY' THEN p_start + 7 * b.instance_length
                    ELSE following.month::date - 1
                        + LEAST(b.recurrence_dom, extract(day FROM following.month + interval '1 month -1 day')::int)
                END
        )
    $$
    """,
        f"{ADDS_NEXT_PERIOD}(uuid, date, date)",
    ),
    # Resolve a user id by email for the pre-identity login and signup flows, which run
    # before a request identity exists. Returns only the id so the definer never exposes
    # the rest of the user row outside the self-only users policy. The comparison folds A to Z on
    # both sides through the C collation, in step with the unique index and fold_email in Python, so
    # one address is one account however it is typed, on any database locale
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {FIND_LOGIN_USER}(p_email text) RETURNS uuid
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT id FROM public.users WHERE lower(email COLLATE "C") = lower(p_email COLLATE "C")
    $$
    """,
        f"{FIND_LOGIN_USER}(text)",
    ),
    # The same lookup for a flow that must reach the account's own mailbox, also returning the address
    # as stored. The caller already holds the address, so this adds only its stored capitals. It
    # takes an address rather than an id so it never turns an id into an email
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {FIND_LOGIN_ACCOUNT}(p_email text) RETURNS TABLE (id uuid, email text)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT u.id, u.email FROM public.users u WHERE lower(u.email COLLATE "C") = lower(p_email COLLATE "C")
    $$
    """,
        f"{FIND_LOGIN_ACCOUNT}(text)",
    ),
    # Return another user's timezone for the few group operations that need it,
    # exposing only the timezone rather than the whole user row
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {USER_TZ}(p_user_id uuid) RETURNS varchar
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT tz FROM public.users WHERE id = p_user_id
    $$
    """,
        f"{USER_TZ}(uuid)",
    ),
    # Touch a group member's personal cache timestamp on their behalf, used when an admin
    # removing them must invalidate their cache even though the per-user write policy scopes
    # cache writes to the caller. Both halves are needed: administering the named group alone
    # would let anyone stamp any user, since creating a group makes the creator its admin, so
    # the target has to be a member of that same group. The caller must therefore stamp before
    # deleting the membership. This narrows the reachable set rather than closing it, because
    # an admin can add a user to their own group without that user agreeing, so the caller
    # still gets there with the target's id and one extra call. plpgsql rather than sql so a
    # denied call raises instead of quietly inserting nothing, and a null target or a
    # connection carrying no identity is refused outright rather than compared to NULL
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {BUMP_GROUP_MEMBER_CACHE}(p_user_id uuid, p_group_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    BEGIN
        IF p_user_id IS NULL OR (p_user_id IS DISTINCT FROM {CURRENT_USER_ID}() AND NOT (
            {IS_GROUP_ADMIN}(p_group_id)
            AND EXISTS (
                SELECT 1 FROM public.group_members gm
                WHERE gm.group_id = p_group_id AND gm.user_id = p_user_id
            )
        )) THEN
            RAISE EXCEPTION 'Not authorized to invalidate the cache for this user'
                USING ERRCODE = 'insufficient_privilege';
        END IF;

        INSERT INTO public.user_cache_states (user_id, changed_at, last_changed_session_id)
        VALUES (p_user_id, clock_timestamp(), NULL)
        ON CONFLICT (user_id) DO UPDATE SET changed_at = clock_timestamp(), last_changed_session_id = NULL;
    END
    $$
    """,
        f"{BUMP_GROUP_MEMBER_CACHE}(uuid, uuid)",
    ),
    # Record a change to accounts or to base budgets for everyone who can see them
    _mark_changed_helper(MARK_ACCOUNTS_CHANGED, "accounts", "account_permissions", "account_id"),
    _mark_changed_helper(MARK_BASE_BUDGETS_CHANGED, "base_budgets", "budget_permissions", "base_budget_id"),
    # What a write to an account needs from its owner's bank records. Only the owner may read those, yet the
    # days a bank supplies and the transactions it sent are protected from everyone who may change the
    # account. Each of these four answers for, or acts on, only the accounts the caller may change
    #
    # The provider each linked account follows and the day its import starts, as a refusal names them
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {LIVE_BANK_LINKS}(p_account_ids uuid[])
    RETURNS TABLE (account_id uuid, provider varchar, provider_name text, import_start date)
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT l.account_id, l.provider, c.provider_name, l.import_start
        FROM public.bank_account_links l
        JOIN public.bank_connections c ON c.id = l.connection_id
        WHERE l.account_id = ANY(p_account_ids)
            AND l.account_id = ANY((SELECT {WRITABLE_ACCOUNT_IDS}())::uuid[])
            AND l.state <> 'unlinked'
    $$
    """,
        f"{LIVE_BANK_LINKS}(uuid[])",
    ),
    # Which of these ledger transactions came from a bank
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {BANK_IMPORTED_TRANSACTION_IDS}(p_transaction_ids uuid[]) RETURNS SETOF uuid
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
        SELECT b.transaction_id FROM public.bank_transactions b
        WHERE b.transaction_id = ANY(p_transaction_ids)
            AND b.account_id = ANY((SELECT {WRITABLE_ACCOUNT_IDS}())::uuid[])
    $$
    """,
        f"{BANK_IMPORTED_TRANSACTION_IDS}(uuid[])",
    ),
    # Lock the bank transactions of these ledger transactions in id order until the caller commits
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {LOCK_BANK_IMPORTS}(p_transaction_ids uuid[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    BEGIN
        PERFORM 1 FROM public.bank_transactions b
        WHERE b.transaction_id = ANY(p_transaction_ids)
            AND b.account_id = ANY((SELECT {WRITABLE_ACCOUNT_IDS}())::uuid[])
        ORDER BY b.id FOR UPDATE;
    END
    $$
    """,
        f"{LOCK_BANK_IMPORTS}(uuid[])",
    ),
    # Part the bank transactions of these ledger transactions from them, before the ledger transactions are
    # deleted or moved to another account. One whose account is linked is dismissed as mark_dismissed does in
    # Python, and any other is deleted. The accounts are locked first, so a link being made is seen here
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {RELEASE_BANK_IMPORTS}(p_transaction_ids uuid[]) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    DECLARE
        v_writable uuid[] := {WRITABLE_ACCOUNT_IDS}();
    BEGIN
        PERFORM 1 FROM public.accounts a
        WHERE a.id = ANY(v_writable)
            AND a.id IN (SELECT b.account_id FROM public.bank_transactions b WHERE b.transaction_id = ANY(p_transaction_ids))
        ORDER BY a.id FOR SHARE;

        UPDATE public.bank_transactions b
        SET disposition = 'dismissed', version = b.version + 1, {_CLEAR_DISMISSED_COLUMNS}
        WHERE b.transaction_id = ANY(p_transaction_ids)
            AND b.account_id = ANY(v_writable)
            AND EXISTS (SELECT 1 FROM public.bank_account_links l WHERE l.account_id = b.account_id AND l.state <> 'unlinked');

        DELETE FROM public.bank_transactions b
        WHERE b.transaction_id = ANY(p_transaction_ids) AND b.account_id = ANY(v_writable);
    END
    $$
    """,
        f"{RELEASE_BANK_IMPORTS}(uuid[])",
    ),
    # Aggregate spend per tracked category for budgets the current user can access
    # The visibility check makes the function self-authorizing rather than trusting its
    # callers, and returns category totals over accounts the reader cannot see row by
    # row, the privacy-respecting design of utilization, without ever exposing the
    # individual transactions to the app role
    #
    # The read starts from the accounts the budget's owner owns, never one shared with them, and
    # reaches their transactions through the account and date index. A built-in category such as
    # Groceries is shared by every user, so a read starting from the tracked category would visit
    # every user's transactions in it.
    #
    # The planner judges an owner's share of the accounts from the number of owners, so on an
    # instance with few users it expects thousands per owner and would rather sort every
    # transaction. OFFSET 0 keeps the transactions subquery its own step, read once per account,
    # whatever that guess. The same guess prices the call high enough to compile it. Compiling
    # costs far more than reading one owner's month, so the function turns it off
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {BUDGET_SPEND_ROWS}(p_budget_ids uuid[], p_now timestamptz)
    RETURNS TABLE (
        id uuid,
        category_id uuid,
        account_id uuid,
        date date,
        account_currency varchar,
        budget_currency varchar,
        amount_sum numeric
    )
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' SET jit = off AS $$
        SELECT b.id, t.category_id, t.account_id, t.dt, a.currency, bb.currency, sum(t.amount)
        FROM public.budgets b
        JOIN public.base_budgets bb ON b.base_budget_id = bb.id
        JOIN public.users budget_owner ON budget_owner.id = bb.owner_id
        JOIN public.budget_tracked_categories btc
            ON btc.base_budget_id = bb.id
            AND btc.added_at <= b.period_end
            AND (btc.removed_at IS NULL OR btc.removed_at > b.period_end)
        JOIN public.accounts a ON a.owner_id = bb.owner_id
        CROSS JOIN LATERAL (
            SELECT spent.category_id, spent.account_id, spent.dt, spent.amount
            FROM public.transactions spent
            WHERE spent.account_id = a.id
                AND spent.category_id = btc.category_id
                AND spent.dt >= b.period_start
                AND spent.dt <= b.period_end
                AND spent.dt <= (p_now AT TIME ZONE budget_owner.tz)::date
                AND NOT spent.is_split
            OFFSET 0
        ) t
        WHERE b.id = ANY(p_budget_ids)
            AND {CAN_ACCESS_BASE_BUDGET}(bb.id)
        GROUP BY b.id, t.category_id, t.account_id, t.dt, a.currency, bb.currency
    $$
    """,
        f"{BUDGET_SPEND_ROWS}(uuid[], timestamptz)",
    ),
    # Deletes every user's runs that were abandoned before being committed or are past their undo
    # window, which a sweep with no request identity could not see through the owner policy. The
    # lifetimes are written into the body rather than taken as arguments, since the app role can
    # execute every helper and must not be able to choose a shorter one. A run another transaction
    # holds is skipped rather than waited on: a commit holding it either lands, and the run is no
    # longer expired, or refuses it as abandoned. Written in plpgsql so creating it does not check
    # the table exists, since migrations that predate import runs create every current helper
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {PRUNE_EXPIRED_IMPORT_RUNS}() RETURNS integer
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
    DECLARE
        pruned integer;
    BEGIN
        WITH expired AS (
            SELECT r.id FROM public.import_runs r
            WHERE (
                r.committed_at IS NULL
                AND r.created_at < now() - make_interval(secs => {int(ABANDONED_RUN_AGE.total_seconds())})
            )
            OR r.committed_at < now() - make_interval(secs => {int(IMPORT_UNDO_WINDOW.total_seconds())})
            FOR UPDATE SKIP LOCKED
        ), deleted AS (
            DELETE FROM public.import_runs r USING expired e WHERE r.id = e.id RETURNING 1
        )
        SELECT count(*)::integer INTO pruned FROM deleted;
        RETURN pruned;
    END
    $$
    """,
        f"{PRUNE_EXPIRED_IMPORT_RUNS}()",
    ),
    # The bank sync worker's functions are plpgsql and their bodies are resolved only when they run,
    # because the bootstrap migration creates every helper before the bank sync tables exist.
    # Each returns only what the worker needs to go on as the owning user
    #
    # Claim the next due jobs across every user, initial and manual first. A queued job waits
    # while its connection has a job running, and a running job whose lease ran out is claimed
    # again as a new attempt, so a crashed worker's job resumes and its first runner can tell it
    # no longer holds it. SKIP LOCKED keeps two workers claiming at once from taking one job
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {CLAIM_BANK_SYNC_JOBS}(p_limit integer)
    RETURNS TABLE (job_id uuid, owner_id uuid, connection_id uuid, kind text, discover boolean, attempt integer)
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    #variable_conflict use_column
    BEGIN{_REFUSE_UNDER_A_REQUEST_IDENTITY}

        RETURN QUERY
        WITH claimable AS (
            SELECT j.id FROM public.bank_sync_jobs j
            WHERE (
                (
                    j.status = 'queued' AND j.run_after <= now()
                    AND NOT EXISTS (
                        SELECT 1 FROM public.bank_sync_jobs r
                        WHERE r.connection_id = j.connection_id AND r.status = 'running'
                    )
                ) OR (j.status = 'running' AND j.lease_expires_at <= now())
            ) AND {_owner_not_marked("j")}
            ORDER BY
                {_CLAIM_RANK_OF_KIND},
                j.run_after,
                j.created_at
            LIMIT p_limit
            FOR UPDATE OF j SKIP LOCKED
        )
        UPDATE public.bank_sync_jobs j
        SET status = 'running', attempt = j.attempt + 1, lease_expires_at = now() + {_JOB_LEASE}
        FROM claimable c
        WHERE j.id = c.id
        RETURNING j.id, j.owner_id, j.connection_id, j.kind::text, j.discover, j.attempt;
    END
    $$
    """,
        f"{CLAIM_BANK_SYNC_JOBS}(integer)",
    ),
    # The connections due for a scheduled sync, by id and owner only. A rejected credential
    # stops automatic sync until the user reconnects. A connection whose bank accounts were never
    # listed, such as one whose claim stopped mid-listing, is due once nothing is queued or running
    # for it and FRESH_DISCOVERY_AGE has passed since it was claimed or its last listing failed
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {LIST_DUE_BANK_CONNECTIONS}(p_now timestamptz)
    RETURNS TABLE (connection_id uuid, owner_id uuid)
    LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
    #variable_conflict use_column
    BEGIN{_REFUSE_UNDER_A_REQUEST_IDENTITY}

        RETURN QUERY
        SELECT c.id, c.owner_id FROM public.bank_connections c
        WHERE c.credential_rejected_at IS NULL
            AND {_owner_not_marked("c")}
            AND (
                c.next_sync_at <= p_now
                OR (
                    c.discovered_at IS NULL
                    AND GREATEST(c.created_at, c.discovery_failed_at) <= p_now - {_FRESH_DISCOVERY_AGE}
                    AND NOT EXISTS (
                        SELECT 1 FROM public.bank_sync_jobs j
                        WHERE j.connection_id = c.id AND j.status IN ('queued', 'running')
                    )
                )
            )
        ORDER BY c.next_sync_at;
    END
    $$
    """,
        f"{LIST_DUE_BANK_CONNECTIONS}(timestamptz)",
    ),
    # Stamp the worker's heartbeat after a due scan. The heartbeat is its table's one row, id 1
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {RECORD_BANK_SYNC_SCAN}(p_now timestamptz) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    BEGIN{_REFUSE_UNDER_A_REQUEST_IDENTITY}

        INSERT INTO public.bank_sync_heartbeat (id, last_scan_at) VALUES (1, p_now)
        ON CONFLICT (id) DO UPDATE SET last_scan_at = EXCLUDED.last_scan_at;
    END
    $$
    """,
        f"{RECORD_BANK_SYNC_SCAN}(timestamptz)",
    ),
    # Deletes every user's jobs finished longer ago than the retention. A sweep with no request
    # identity could not see them through the owner policy. The retention is written into the body rather
    # than taken as an argument, since the app role can execute every helper and must not be able to
    # choose a shorter one. Written in plpgsql so creating it does not check the table exists
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {PRUNE_FINISHED_BANK_SYNC_JOBS}() RETURNS integer
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
    DECLARE
        pruned integer;
    BEGIN
        WITH deleted AS (
            DELETE FROM public.bank_sync_jobs WHERE finished_at < now() - {_FINISHED_JOB_RETENTION} RETURNING 1
        )
        SELECT count(*)::integer INTO pruned FROM deleted;
        RETURN pruned;
    END
    $$
    """,
        f"{PRUNE_FINISHED_BANK_SYNC_JOBS}()",
    ),
    # Deletes every user's bank sign-ins past their expiry. A return refuses one past it anyway, so this
    # only clears the encrypted credentials it keeps. Written in plpgsql so creating it does not check
    # the table exists, since migrations that predate the table create every current helper
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {PRUNE_EXPIRED_BANK_AUTHORIZATIONS}() RETURNS integer
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
    DECLARE
        pruned integer;
    BEGIN
        WITH deleted AS (
            DELETE FROM public.bank_authorizations WHERE expires_at < now() RETURNING 1
        )
        SELECT count(*)::integer INTO pruned FROM deleted;
        RETURN pruned;
    END
    $$
    """,
        f"{PRUNE_EXPIRED_BANK_AUTHORIZATIONS}()",
    ),
    # Raise a user's saved copy key number, so every copy a browser saved under an earlier
    # number becomes unreadable. The users policy lets a request write only its own row, but the lockout that
    # ends a user's sessions runs before any identity is set, so the write goes through here. A call
    # under another user's identity is refused, so a signed-in request can rotate only its own key. With
    # no identity the function accepts any user id and only its callers limit it. They are the lockout and
    # the reset, each naming the account just locked or reset, and the start that ends sessions whose
    # sign-in provider is gone, naming each account it ends one of. The worst a stray call does is make
    # that user's browser fetch its data again. Written in plpgsql so creating it does not check
    # the column exists, since migrations that predate it create every current helper
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {ROTATE_SAVED_COPY_KEY}(p_user_id uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
    BEGIN
        IF {CURRENT_USER_ID}() IS NOT NULL AND {CURRENT_USER_ID}() <> p_user_id THEN
            RAISE EXCEPTION 'Not authorized to rotate the saved copy key of this user'
                USING ERRCODE = 'insufficient_privilege';
        END IF;

        UPDATE public.users SET saved_copy_key_version = saved_copy_key_version + 1 WHERE id = p_user_id;
    END
    $$
    """,
        f"{ROTATE_SAVED_COPY_KEY}(uuid)",
    ),
    # The users whose profile deletion has started, by id only, for the cleanup that finishes it and the
    # request that began it. A profile marked with a due time is listed only once the time has passed, and
    # one marked with none, such as one marked before waiting existed, is listed at once. Only the cleanup,
    # connecting with no request identity, may see across users, so a call made under an identity is
    # refused. Written in plpgsql so creating it does not check the columns exist, since migrations that
    # predate them create every current helper
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {LIST_PROFILES_TO_DELETE}() RETURNS SETOF uuid
    LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
    BEGIN
        IF {CURRENT_USER_ID}() IS NOT NULL THEN
            RAISE EXCEPTION 'Only the cleanup may list the profiles to delete'
                USING ERRCODE = 'insufficient_privilege';
        END IF;

        RETURN QUERY SELECT u.id FROM public.users u
            WHERE u.deletion_requested_at IS NOT NULL AND (u.deletion_due_at IS NULL OR u.deletion_due_at <= now())
            ORDER BY u.deletion_requested_at;
    END
    $$
    """,
        f"{LIST_PROFILES_TO_DELETE}()",
    ),
    # One batch of users in id order after a given id, with when each signed up and last signed in, for
    # code built on the app. Users being deleted are left out. Only code with no request identity may see
    # across users, so a call made under one is refused. Written in plpgsql so creating it does not check
    # the table of last sign-ins exists, since migrations that predate it create every current helper
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {LIST_USERS}(p_after uuid, p_limit integer)
    RETURNS TABLE (id uuid, email varchar, created_at timestamptz, last_signed_in_at timestamptz)
    LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
    BEGIN
        IF {CURRENT_USER_ID}() IS NOT NULL THEN
            RAISE EXCEPTION 'Only code with no request identity may list users'
                USING ERRCODE = 'insufficient_privilege';
        END IF;

        RETURN QUERY
            SELECT u.id, u.email, u.created_at, s.last_signed_in_at
            FROM public.users u
            LEFT JOIN public.user_last_sign_ins s ON s.user_id = u.id
            WHERE u.deletion_requested_at IS NULL AND (p_after IS NULL OR u.id > p_after)
            ORDER BY u.id
            LIMIT p_limit;
    END
    $$
    """,
        f"{LIST_USERS}(uuid, integer)",
    ),
    # The users whose waiting profile is due a reminder, by id only: the deletion is due within the
    # reminder lead, was requested more than the lead before its due time, and no reminder was sent. Only
    # the cleanup, with no request identity, may see across users. Written in plpgsql so creating it
    # does not check the columns exist
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {LIST_PROFILES_TO_REMIND}() RETURNS SETOF uuid
    LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
    BEGIN
        IF {CURRENT_USER_ID}() IS NOT NULL THEN
            RAISE EXCEPTION 'Only the cleanup may list the profiles to remind'
                USING ERRCODE = 'insufficient_privilege';
        END IF;

        RETURN QUERY SELECT u.id FROM public.users u
            WHERE u.deletion_requested_at IS NOT NULL
                AND u.deletion_due_at > now()
                AND u.deletion_due_at <= now() + {_DELETION_REMINDER_LEAD}
                AND u.deletion_requested_at < u.deletion_due_at - {_DELETION_REMINDER_LEAD}
                AND u.deletion_reminder_sent_at IS NULL
            ORDER BY u.deletion_due_at;
    END
    $$
    """,
        f"{LIST_PROFILES_TO_REMIND}()",
    ),
    # The revisions the database is migrated to. The worker compares them with the head it
    # ships before it starts. The app role can't read the migration history itself, and the
    # revision says nothing about any user, so this one refuses no one. A database never
    # migrated, such as the test schema built from the models, has no history and returns none
    _Helper(
        f"""
    CREATE OR REPLACE FUNCTION {MIGRATION_REVISIONS}() RETURNS SETOF text
    LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
    BEGIN
        IF to_regclass('public.alembic_version') IS NULL THEN
            RETURN;
        END IF;
        RETURN QUERY SELECT version_num::text FROM public.alembic_version;
    END
    $$
    """,
        f"{MIGRATION_REVISIONS}()",
    ),
)


# The set helpers the access rules test membership in, each after the ones it calls
_SET_HELPER_SIGNATURES = (
    f"{ADMINISTERED_GROUP_IDS}()",
    f"{ACCESSIBLE_GROUP_IDS}()",
    f"{ACCESSIBLE_ACCOUNT_IDS}()",
    f"{ACCESSIBLE_BASE_BUDGET_IDS}()",
    f"{WRITABLE_ACCOUNT_IDS}()",
    f"{WRITABLE_BASE_BUDGET_IDS}()",
)


def create_helper_functions(connection: Connection) -> None:
    """Create every SECURITY DEFINER helper the policies and the app rely on

    Older migrations call this too, building the helpers from today's source against a schema that
    may lack a column a body reads, such as the split columns budget spend skips. Postgres checks a
    SQL body's columns at creation, so the check is off for this transaction and the bodies are
    checked when called, which no migration does
    """
    connection.execute(text("SET LOCAL check_function_bodies = off"))
    _drop_obsolete_helper_functions(connection)
    for helper in _HELPERS:
        connection.execute(text(helper.create_sql))


def create_set_helpers(connection: Connection) -> None:
    """Create the set helpers the access rules name, from the same definitions as every other helper

    A migration that secures a table builds its rule from the app's source. That rule can name a set
    helper a database from before the helpers' own revision doesn't have yet. Their bodies read only
    tables every database with row-level security already has
    """
    helpers = {helper.drop_signature: helper for helper in _HELPERS}
    for signature in _SET_HELPER_SIGNATURES:
        connection.execute(text(helpers[signature].create_sql))


def drop_helper_functions(connection: Connection) -> None:
    """Drop every helper function when row-level security is removed"""
    _drop_obsolete_helper_functions(connection)
    for helper in _HELPERS:
        connection.execute(text(f"DROP FUNCTION IF EXISTS {helper.drop_signature}"))


def _drop_obsolete_helper_functions(connection: Connection) -> None:
    """Drop retired helper signatures the app no longer creates"""
    for signature in _OBSOLETE_SIGNATURES:
        connection.execute(text(f"DROP FUNCTION IF EXISTS {signature}"))
