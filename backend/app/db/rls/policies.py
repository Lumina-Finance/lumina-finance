"""Row-level security table policies and grants

The policies reference the helper names from the functions module, so a renamed helper
flows through here without a separate edit. Function calls are schema-qualified so a
changed search_path cannot route them to a different function
"""

from typing import NamedTuple

from sqlalchemy import Connection, text

from app.config.database import APP_DB_USER
from app.db.rls.functions import (
    ACCESSIBLE_ACCOUNT_IDS,
    ACCESSIBLE_BASE_BUDGET_IDS,
    ACCESSIBLE_GROUP_IDS,
    ADDS_NEXT_PERIOD,
    ADMINISTERED_GROUP_IDS,
    CAN_ACCESS_ACCOUNT,
    CAN_ACCESS_BASE_BUDGET,
    CAN_ACCESS_GROUP,
    CHANGES_ONLY_BUDGET_NAME,
    CURRENT_USER_ID,
    KEEPS_TAX_ADVANTAGED_CATEGORY,
    KEEPS_TRANSACTION_IN,
    WRITABLE_ACCOUNT_IDS,
    WRITABLE_BASE_BUDGET_IDS,
    create_set_helpers,
)

# Table privileges the app role holds on the data it serves
APP_TABLE_PRIVILEGES = "SELECT, INSERT, UPDATE, DELETE"

# The columns the app role may set on a new row and never update, by table. A policy judges an update
# without the stored row beside it, so someone allowed to change a shared record could otherwise make it
# their own, and a changed id would let a row pass for another. A budget period's dates decide which of the
# owner's spending it shows, so nobody moves a period either
_FIXED_COLUMNS = {
    "accounts": ("id", "owner_id"),
    "base_budgets": ("id", "owner_id"),
    "budgets": ("id", "base_budget_id", "period_start", "period_end"),
    "groups": ("id", "owner_id"),
    "transactions": ("id",),
}


def _in_set(column: str, helper: str) -> str:
    """Return a rule's test that a column's value is in the set a helper works out

    The subquery makes Postgres run the helper once per statement, before any row is read, so the
    test can be looked up in an index on the column rather than checked against every user's rows.
    The cast keeps ANY reading the helper's one array, not a subquery's rows
    """
    return f"{column} = ANY((SELECT {helper}())::uuid[])"


# Read tests built on those sets, one per kind of key a row is reached through
_SEES_ACCOUNT = _in_set("account_id", ACCESSIBLE_ACCOUNT_IDS)
_SEES_BASE_BUDGET = _in_set("base_budget_id", ACCESSIBLE_BASE_BUDGET_IDS)
_SEES_GROUP = _in_set("group_id", ACCESSIBLE_GROUP_IDS)

# Write tests, passed by an account's or a budget's owner and by anyone they gave write access to it
_WRITES_ACCOUNT = _in_set("account_id", WRITABLE_ACCOUNT_IDS)
_WRITES_BASE_BUDGET = _in_set("base_budget_id", WRITABLE_BASE_BUDGET_IDS)
_ADMINISTERS_GROUP = _in_set("group_id", ADMINISTERED_GROUP_IDS)


def _names(column: str, table: str, condition: str) -> str:
    """Return a rule's test that a column names a row the current user can see and that meets a condition

    The condition calls that row named
    """
    # Built only from this module's own table, column and helper names, never user input
    return f"EXISTS (SELECT 1 FROM public.{table} named WHERE named.id = {column} AND {condition})"  # noqa: S608


# Whether the current user owns the group a row names
_OWNS_GROUP = _names("group_id", "groups", f"named.owner_id = {CURRENT_USER_ID}()")

# Whether the current user owns the base budget a row names
_OWNS_BASE_BUDGET = _names("base_budget_id", "base_budgets", f"named.owner_id = {CURRENT_USER_ID}()")

# Whether the bank connection a row names is one the current user can see
_SEES_CONNECTION = "EXISTS (SELECT 1 FROM public.bank_connections c WHERE c.id = connection_id)"

# Whether the ledger transaction a row names is one the current user can see
_SEES_LEDGER_ROW = "EXISTS (SELECT 1 FROM public.transactions t WHERE t.id = transaction_id)"

# Whether the merchant or category a row names, when it names one, is one the current user can see
_SEES_NAMED_MERCHANT = "(merchant_id IS NULL OR EXISTS (SELECT 1 FROM public.merchants m WHERE m.id = merchant_id))"
_SEES_NAMED_CATEGORY = "(category_id IS NULL OR EXISTS (SELECT 1 FROM public.categories c WHERE c.id = category_id))"

# Whether the import run a bank transaction names, when it names one, is one the current user can see. That keeps
# one user from pointing a waiting file row at another's run, found by id, whose undo would then delete it. A database
# from before the column existed is secured without it (see _check_expression)
_SEES_NAMED_IMPORT_RUN_CLAUSE = " AND (import_run_id IS NULL OR EXISTS (SELECT 1 FROM public.import_runs r WHERE r.id = import_run_id))"

# Whether the account a bank account was set up as, when it was, is one the current user can use. A database
# from before the column existed is secured without it too
_USES_SET_UP_ACCOUNT_CLAUSE = f" AND (set_up_account_id IS NULL OR {CAN_ACCESS_ACCOUNT}(set_up_account_id))"

# The clauses naming a column younger than its table, by table, with that column
_LATER_COLUMN_CLAUSES = {
    "bank_transactions": ("import_run_id", _SEES_NAMED_IMPORT_RUN_CLAUSE),
    "bank_external_accounts": ("set_up_account_id", _USES_SET_UP_ACCOUNT_CLAUSE),
}


class _CommandRules(NamedTuple):
    """The rule each command follows on a table people share, where reading a row doesn't allow changing it"""

    read: str
    insert: str

    # Which rows an update reaches, and what they must pass once changed. Locking a row, such as with
    # SELECT ... FOR UPDATE, follows update_using too
    update_using: str
    update_check: str
    delete: str


def _shared(read: str, write: str) -> _CommandRules:
    """Return the rules of a table whose every change follows one test"""
    return _CommandRules(read, insert=write, update_using=write, update_check=write, delete=write)


def _grants(read: str, resources: str, resource_id: str) -> _CommandRules:
    """Return the rules of a table of grants, which only the resource's owner changes

    Write access doesn't count, so nobody raises their own or passes theirs on. The rule asks
    the resource who owns it, since older migrations build this rule before a grant names the owner itself
    """
    return _shared(read, _names(resource_id, resources, f"named.owner_id = {CURRENT_USER_ID}()"))


_OWNS_ROW = f"owner_id = {CURRENT_USER_ID}()"
_READS_ACCOUNT_ROW = f"{_OWNS_ROW} OR {_in_set('id', ACCESSIBLE_ACCOUNT_IDS)}"
_SEES_REFUND = "EXISTS (SELECT 1 FROM public.transactions t WHERE t.id = refund_transaction_id)"
_SEES_REFUNDED = "EXISTS (SELECT 1 FROM public.transactions t WHERE t.id = original_transaction_id)"
_ON_WRITABLE_ACCOUNT = _in_set("named.account_id", WRITABLE_ACCOUNT_IDS)
_WRITES_TAGGED = _names("transaction_id", "transactions", _ON_WRITABLE_ACCOUNT)
_SEES_TAG = "EXISTS (SELECT 1 FROM public.tags g WHERE g.id = tag_id)"

# Tables holding what people share, whose policies tell reading from changing. A single policy can't:
# its USING clause covers reads, updates and deletes alike
#
# An update of an account or a transaction reaches every row the user reads, and its check then refuses
# a change they may not make. Recording a transfer or a refund against a row someone can only read locks
# it, and a lock follows the same clause. It also makes the refusal an error rather than an update of no rows
COMMAND_SECURED_TABLES = {
    "accounts": _CommandRules(
        read=_READS_ACCOUNT_ROW,
        insert=_OWNS_ROW,
        update_using=_READS_ACCOUNT_ROW,
        update_check=f"{_in_set('id', WRITABLE_ACCOUNT_IDS)} AND {KEEPS_TAX_ADVANTAGED_CATEGORY}(id, tax_advantaged_category_id)",
        delete=_OWNS_ROW,
    ),
    "account_balance_snapshots": _shared(_SEES_ACCOUNT, _WRITES_ACCOUNT),
    "account_permissions": _grants(f"{CAN_ACCESS_ACCOUNT}(account_id)", "accounts", "account_id"),
    "account_import_layouts": _shared(_SEES_ACCOUNT, _WRITES_ACCOUNT),
    "account_import_sources": _shared(_SEES_ACCOUNT, _WRITES_ACCOUNT),
    "transactions": _CommandRules(
        read=_SEES_ACCOUNT,
        insert=_WRITES_ACCOUNT,
        update_using=_SEES_ACCOUNT,
        update_check=f"{KEEPS_TRANSACTION_IN}(id, account_id, (SELECT {WRITABLE_ACCOUNT_IDS}()))",
        delete=_WRITES_ACCOUNT,
    ),
    "base_budgets": _CommandRules(
        read=f"{_OWNS_ROW} OR {_in_set('id', ACCESSIBLE_BASE_BUDGET_IDS)}",
        insert=_OWNS_ROW,
        update_using=_in_set("id", WRITABLE_BASE_BUDGET_IDS),
        update_check=f"{_in_set('id', WRITABLE_BASE_BUDGET_IDS)} AND {CHANGES_ONLY_BUDGET_NAME}(id, to_jsonb(base_budgets))",
        delete=_OWNS_ROW,
    ),
    # A budget totals its owner's spending in its categories over its periods, from accounts other people
    # may not open. So only the owner chooses either, and write access changes a period's limit and adds the
    # next period the owner's own schedule makes due
    "budgets": _CommandRules(
        read=_SEES_BASE_BUDGET,
        insert=f"{_OWNS_BASE_BUDGET} OR ({_WRITES_BASE_BUDGET} AND {ADDS_NEXT_PERIOD}(base_budget_id, period_start, period_end))",
        update_using=_WRITES_BASE_BUDGET,
        update_check=_WRITES_BASE_BUDGET,
        delete=_OWNS_BASE_BUDGET,
    ),
    "budget_tracked_categories": _shared(_SEES_BASE_BUDGET, _OWNS_BASE_BUDGET),
    "budget_permissions": _grants(f"{CAN_ACCESS_BASE_BUDGET}(base_budget_id)", "base_budgets", "base_budget_id"),
    # Only the owner makes an admin. An admin adds and removes plain members and other admins but not
    # the owner, and anyone may leave
    "group_members": _CommandRules(
        read=f"{CAN_ACCESS_GROUP}(group_id)",
        insert=f"{_OWNS_GROUP} OR ({_ADMINISTERS_GROUP} AND NOT is_admin)",
        update_using=_OWNS_GROUP,
        update_check=_OWNS_GROUP,
        delete=(
            f"user_id = {CURRENT_USER_ID}() OR {_OWNS_GROUP}"
            f" OR ({_ADMINISTERS_GROUP} AND NOT {_names('group_id', 'groups', 'named.owner_id = user_id')})"
        ),
    ),
    # A link belongs to its refund, so linking one needs write access to the refund's account and only
    # a view of the expense
    "transaction_links": _shared(
        f"{_SEES_REFUND} AND {_SEES_REFUNDED}",
        f"{_names('refund_transaction_id', 'transactions', _ON_WRITABLE_ACCOUNT)} AND {_SEES_REFUNDED}",
    ),
    "transaction_tags": _CommandRules(
        read=_SEES_LEDGER_ROW,
        insert=f"{_WRITES_TAGGED} AND {_SEES_TAG}",
        update_using=_WRITES_TAGGED,
        update_check=f"{_WRITES_TAGGED} AND {_SEES_TAG}",
        delete=_WRITES_TAGGED,
    ),
}

# (table, USING, WITH CHECK) for tables secured by a single policy. A read rule on a table
# holding personal rows tests membership in a set worked out once per statement, so a read
# narrows to the caller's rows by key. A write rule checks only the rows written, so it may call
# the row helper. Where a table's set is worked out by reading the table itself, the read rule
# also lists the direct owner test so a creator can read back the row it just inserted, since the
# set comes from a snapshot that predates the row inside the same INSERT ... RETURNING statement.
# Tables only grouped resources fill keep their row helpers
SECURED_TABLES = (
    ("group_cache_states", f"{CAN_ACCESS_GROUP}(group_id)", f"{CAN_ACCESS_GROUP}(group_id)"),
    # The one row is every user's to read and move, but never without a signed-in identity
    ("shared_cache_state", f"{CURRENT_USER_ID}() IS NOT NULL", f"{CURRENT_USER_ID}() IS NOT NULL"),
    ("user_cache_states", f"user_id = {CURRENT_USER_ID}()", f"user_id = {CURRENT_USER_ID}()"),
    ("user_runway_accounts", f"user_id = {CURRENT_USER_ID}()", f"user_id = {CURRENT_USER_ID}() AND {CAN_ACCESS_ACCOUNT}(account_id)"),
    ("user_credit_excluded_accounts", f"user_id = {CURRENT_USER_ID}()", f"user_id = {CURRENT_USER_ID}() AND {CAN_ACCESS_ACCOUNT}(account_id)"),
    ("saved_insights_ranges", f"user_id = {CURRENT_USER_ID}()", f"user_id = {CURRENT_USER_ID}()"),
    ("user_last_sign_ins", f"user_id = {CURRENT_USER_ID}()", f"user_id = {CURRENT_USER_ID}()"),
    # Who added an institution is the adder's alone to read, though the institution is everyone's
    ("institution_submissions", f"user_id = {CURRENT_USER_ID}()", f"user_id = {CURRENT_USER_ID}()"),
    ("import_runs", f"owner_id = {CURRENT_USER_ID}()", f"owner_id = {CURRENT_USER_ID}()"),
    ("import_staged_rows", f"owner_id = {CURRENT_USER_ID}()", f"owner_id = {CURRENT_USER_ID}()"),
    # Bank sync records belong to their owner. Those tied to an account also need access to it, write
    # access to add or change one. Each keeps a single policy, since its rows are only ever one
    # person's and a migration replaces the bank_transactions policy by its name. Foreign keys skip
    # row-level security, so a write naming a connection or a ledger row also has to see it. That
    # keeps one user from attaching rows to another's
    ("bank_connections", f"owner_id = {CURRENT_USER_ID}()", f"owner_id = {CURRENT_USER_ID}()"),
    ("bank_provider_requests", f"owner_id = {CURRENT_USER_ID}()", f"owner_id = {CURRENT_USER_ID}() AND {_SEES_CONNECTION}"),
    (
        "bank_external_accounts",
        f"owner_id = {CURRENT_USER_ID}()",
        f"owner_id = {CURRENT_USER_ID}() AND {_SEES_CONNECTION}" + _USES_SET_UP_ACCOUNT_CLAUSE,
    ),
    (
        "bank_account_links",
        f"owner_id = {CURRENT_USER_ID}() AND {_SEES_ACCOUNT}",
        f"owner_id = {CURRENT_USER_ID}() AND {_WRITES_ACCOUNT} AND (connection_id IS NULL OR {_SEES_CONNECTION})",
    ),
    (
        "bank_transactions",
        f"owner_id = {CURRENT_USER_ID}() AND {_SEES_ACCOUNT}",
        f"owner_id = {CURRENT_USER_ID}() AND {_WRITES_ACCOUNT} AND (transaction_id IS NULL OR {_SEES_LEDGER_ROW})"
        + _SEES_NAMED_IMPORT_RUN_CLAUSE,
    ),
    (
        "bank_pending_transactions",
        f"owner_id = {CURRENT_USER_ID}() AND {_SEES_ACCOUNT}",
        f"owner_id = {CURRENT_USER_ID}() AND {_WRITES_ACCOUNT}",
    ),
    (
        "bank_holds",
        f"owner_id = {CURRENT_USER_ID}() AND {_SEES_ACCOUNT}",
        f"owner_id = {CURRENT_USER_ID}() AND {_WRITES_ACCOUNT}",
    ),
    ("bank_sync_jobs", f"owner_id = {CURRENT_USER_ID}()", f"owner_id = {CURRENT_USER_ID}() AND {_SEES_CONNECTION}"),
    (
        "bank_authorizations",
        f"owner_id = {CURRENT_USER_ID}()",
        f"owner_id = {CURRENT_USER_ID}() AND (connection_id IS NULL OR {_SEES_CONNECTION}) "
        f"AND (return_account_id IS NULL OR {CAN_ACCESS_ACCOUNT}(return_account_id))",
    ),
    ("users", f"id = {CURRENT_USER_ID}()", f"id = {CURRENT_USER_ID}()"),
    (
        "tags",
        f"owner_id = {CURRENT_USER_ID}() OR {_SEES_GROUP}",
        f"owner_id = {CURRENT_USER_ID}() OR {CAN_ACCESS_GROUP}(group_id)",
    ),
    (
        "tax_advantaged_categories",
        f"category_owner_user_id = {CURRENT_USER_ID}() OR {_SEES_GROUP}",
        f"category_owner_user_id = {CURRENT_USER_ID}() OR {CAN_ACCESS_GROUP}(group_id)",
    ),
    (
        "tax_advantaged_category_limits",
        "EXISTS (SELECT 1 FROM public.tax_advantaged_categories t WHERE t.id = tax_advantaged_category_id)",
        "EXISTS (SELECT 1 FROM public.tax_advantaged_categories t WHERE t.id = tax_advantaged_category_id)",
    ),
    # Foreign keys skip row-level security, so a rule naming a merchant or category also has to see
    # it. That keeps one user from putting another's, found by id, on a rule of their own
    (
        "import_rules",
        f"owner_id = {CURRENT_USER_ID}()",
        f"owner_id = {CURRENT_USER_ID}() AND {_SEES_NAMED_MERCHANT} AND {_SEES_NAMED_CATEGORY}",
    ),
    (
        "import_rule_tags",
        "EXISTS (SELECT 1 FROM public.import_rules r WHERE r.id = import_rule_id)",
        "EXISTS (SELECT 1 FROM public.import_rules r WHERE r.id = import_rule_id) AND EXISTS (SELECT 1 FROM public.tags g WHERE g.id = tag_id)",
    ),
)

# Tables the app role reads with no per-row scoping, either because every authenticated
# user reads the same reference rows or because the row describes the deployment itself
GLOBAL_READ_TABLES = (
    "bank_sync_heartbeat",
    "bank_transaction_key_fingerprint",
    "currencies",
    "encryption_key_fingerprint",
    "institutions",
)

# Auth tables stay out of RLS because the login and token flows query them before a
# request identity exists, always by exact id, so the queries already scope them
AUTH_TABLES = (
    "auth_identities",
    "password_credentials",
    "auth_sessions",
    "auth_tokens",
    "password_reset_tokens",
    "email_change_requests",
    "email_change_request_records",
    "login_lockouts",
    "signup_email_sends",
    "mfa_challenges",
    "totp_credentials",
    "recovery_codes",
    "webauthn_credentials",
    "webauthn_challenges",
    "oidc_providers",
    "oidc_identities",
    "oidc_authorization_requests",
)


def apply_policies(connection: Connection) -> None:
    """Enable the policies and grant the app role the access it serves"""
    for table, using_expr, check_expr in SECURED_TABLES:
        # A table added after the bootstrap RLS migration is created and secured by its own
        # later migration, so a from-scratch upgrade reaches this loop before that table
        # exists, while the test harness builds the full schema first and secures it here
        # The coverage guard test is what proves every registered table ends up secured
        if not _table_exists(connection, table):
            continue
        _secure_table(connection, table, using_expr, _check_expression(connection, table, check_expr))
    for table, rules in COMMAND_SECURED_TABLES.items():
        if not _table_exists(connection, table):
            continue
        _secure_table_by_command(connection, table, rules)
    _secure_categories(connection)
    _secure_merchants(connection)
    _secure_groups(connection)

    for table in GLOBAL_READ_TABLES:
        # A table added after the bootstrap RLS migration is created by its own later
        # migration, so a from-scratch upgrade reaches this loop before that table exists.
        # The apply-rls run after migrations is what grants it
        if not _table_exists(connection, table):
            continue
        connection.execute(text(f'GRANT SELECT ON public.{table} TO "{APP_DB_USER}"'))
    # Institutions are submitted and corrected by the users who read them, so the app role
    # writes the table as well, while the rest of the global-read tables stay read-only to it
    connection.execute(text(f'GRANT INSERT, UPDATE ON public.institutions TO "{APP_DB_USER}"'))
    for table in AUTH_TABLES:
        # A later migration can add an auth table after this bootstrap runs, so skip any
        # not yet created and let that migration grant the app role through grant_auth_table
        if not _table_exists(connection, table):
            continue
        connection.execute(text(f'GRANT {APP_TABLE_PRIVILEGES} ON public.{table} TO "{APP_DB_USER}"'))

    # The app role evaluates the policies and the auth flows, so it must execute the
    # helpers, while their SECURITY DEFINER owner is what reaches the underlying rows
    connection.execute(text(f'GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO "{APP_DB_USER}"'))


def _table_exists(connection: Connection, table: str) -> bool:
    """Whether a public table is already present in the database"""
    return connection.execute(text("SELECT to_regclass(:qualified)"), {"qualified": f"public.{table}"}).scalar() is not None


def _column_exists(connection: Connection, table: str, column: str) -> bool:
    """Whether a column is already present on a public table"""
    return (
        connection.execute(
            text("SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = :table AND column_name = :column"),
            {"table": table, "column": column},
        ).scalar()
        is not None
    )


def _check_expression(connection: Connection, table: str, check_expr: str) -> str:
    """Return a table's write rule as the database can hold it now

    The migration that creates a table secures it with today's rule, before a later revision has added
    every column that rule names, so the clause naming such a column stands out there. The revision
    adding the column replaces the policy with the whole rule
    """
    if table in _LATER_COLUMN_CLAUSES:
        column, clause = _LATER_COLUMN_CLAUSES[table]
        if not _column_exists(connection, table, column):
            return check_expr.removesuffix(clause)
    return check_expr


def secure_registered_table(connection: Connection, table: str) -> None:
    """Enable row-level security on one already-created table using its registered policy

    Incremental migrations that add a secured table call this so its single definition, in
    SECURED_TABLES or COMMAND_SECURED_TABLES, stays the only source of the table's access rule. That
    rule is today's, so it can name a helper newer than the migration. The set helpers are created
    first for that reason, and a rule naming any other new helper needs it created here too, or
    upgrading an older database fails
    """
    if table in COMMAND_SECURED_TABLES:
        create_set_helpers(connection)
        _secure_table_by_command(connection, table, COMMAND_SECURED_TABLES[table])
        return
    for name, using_expr, check_expr in SECURED_TABLES:
        if name == table:
            create_set_helpers(connection)
            _secure_table(connection, name, using_expr, _check_expression(connection, name, check_expr))
            return
    raise KeyError(f"No registered row-level security policy for table {table!r}")


def grant_auth_table(connection: Connection, table: str) -> None:
    """Grant the app role on one auth table added after the bootstrap migration

    Auth tables carry no row-level policy, so an incremental migration that adds one calls
    this to give the app role the same access the bootstrap grants the original auth tables
    """
    if table not in AUTH_TABLES:
        raise KeyError(f"{table!r} is not a registered auth table")
    connection.execute(text(f'GRANT {APP_TABLE_PRIVILEGES} ON public.{table} TO "{APP_DB_USER}"'))


def grant_global_read_table(connection: Connection, table: str) -> None:
    """Grant the app role on one global-read table added after the bootstrap migration

    Global-read tables carry no row-level policy, so an incremental migration that adds one
    calls this to give the app role the read access the bootstrap grants the original ones
    """
    if table not in GLOBAL_READ_TABLES:
        raise KeyError(f"{table!r} is not a registered global-read table")
    connection.execute(text(f'GRANT SELECT ON public.{table} TO "{APP_DB_USER}"'))


def drop_policies(connection: Connection) -> None:
    """Drop every policy and disable row-level security on every public table"""
    connection.execute(
        text(
            "DO $$ DECLARE r record; BEGIN "
            "FOR r IN SELECT tablename, policyname FROM pg_policies WHERE schemaname = 'public' LOOP "
            "EXECUTE format('DROP POLICY %I ON public.%I', r.policyname, r.tablename); "
            "END LOOP; "
            "FOR r IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP "
            "EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', r.tablename); "
            "END LOOP; END $$"
        )
    )


def _secure_table(connection: Connection, table: str, using_expr: str, check_expr: str) -> None:
    """Enable RLS on a table, add its single access policy, and grant the app role"""
    connection.execute(text(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY"))
    connection.execute(text(f"CREATE POLICY {table}_access ON public.{table} USING ({using_expr}) WITH CHECK ({check_expr})"))
    connection.execute(text(f'GRANT {APP_TABLE_PRIVILEGES} ON public.{table} TO "{APP_DB_USER}"'))


def _secure_table_by_command(connection: Connection, table: str, rules: _CommandRules) -> None:
    """Enable RLS on a table, add a policy for each command, and grant the app role

    The read policy has the name a single policy has, since an older migration's downgrade alters it by that name
    """
    connection.execute(text(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY"))
    connection.execute(text(f"CREATE POLICY {table}_access ON public.{table} FOR SELECT USING ({rules.read})"))
    connection.execute(text(f"CREATE POLICY {table}_insert ON public.{table} FOR INSERT WITH CHECK ({rules.insert})"))
    connection.execute(
        text(f"CREATE POLICY {table}_update ON public.{table} FOR UPDATE USING ({rules.update_using}) WITH CHECK ({rules.update_check})")
    )
    connection.execute(text(f"CREATE POLICY {table}_delete ON public.{table} FOR DELETE USING ({rules.delete})"))
    connection.execute(text(f'GRANT {APP_TABLE_PRIVILEGES} ON public.{table} TO "{APP_DB_USER}"'))
    if table in _FIXED_COLUMNS:
        _fix_columns(connection, table)


def _fix_columns(connection: Connection, table: str) -> None:
    """Replace the app role's update of a whole table with one of every column but the fixed ones

    A grant names the columns the table has now. One added later is updatable from the next start,
    since every start applies the policies after migrating
    """
    columns = connection.execute(
        text(
            "SELECT string_agg(quote_ident(column_name), ', ') FROM information_schema.columns"
            " WHERE table_schema = 'public' AND table_name = :table AND column_name <> ALL(:fixed)"
        ),
        {"table": table, "fixed": list(_FIXED_COLUMNS[table])},
    ).scalar()
    connection.execute(text(f'REVOKE UPDATE ON public.{table} FROM "{APP_DB_USER}"'))
    connection.execute(text(f'GRANT UPDATE ({columns}) ON public.{table} TO "{APP_DB_USER}"'))


def _secure_categories(connection: Connection) -> None:
    """Enable RLS on categories, keeping system rows readable but app-immutable"""
    connection.execute(text("ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY"))
    connection.execute(
        text(
            "CREATE POLICY categories_read ON public.categories FOR SELECT"
            f" USING (is_system OR owner_id = {CURRENT_USER_ID}() OR {_SEES_GROUP})"
        )
    )

    # System categories are seeded by the migrator, so the app role can only write
    # its own personal or group categories
    scoped = f"(owner_id = {CURRENT_USER_ID}() OR {CAN_ACCESS_GROUP}(group_id)) AND NOT is_system"
    connection.execute(text(f"CREATE POLICY categories_insert ON public.categories FOR INSERT WITH CHECK ({scoped})"))
    connection.execute(text(f"CREATE POLICY categories_update ON public.categories FOR UPDATE USING ({scoped}) WITH CHECK ({scoped})"))
    connection.execute(text(f"CREATE POLICY categories_delete ON public.categories FOR DELETE USING ({scoped})"))
    connection.execute(text(f'GRANT {APP_TABLE_PRIVILEGES} ON public.categories TO "{APP_DB_USER}"'))


def _secure_merchants(connection: Connection) -> None:
    """Enable RLS on merchants, keeping system rows readable but app-immutable"""
    owned = f"owner_id = {CURRENT_USER_ID}() OR {CAN_ACCESS_GROUP}(group_id)"

    # The bootstrap migration replays this against a database from before is_system existed, so the
    # ownership-only rule stands in there. Nothing in the migration chain corrects it: the deploy
    # re-applies these policies after migrating, which is when the system rows become readable
    if not _column_exists(connection, "merchants", "is_system"):
        _secure_table(connection, "merchants", owned, owned)
        return

    connection.execute(text("ALTER TABLE public.merchants ENABLE ROW LEVEL SECURITY"))
    connection.execute(
        text(
            f"CREATE POLICY merchants_read ON public.merchants FOR SELECT USING (is_system OR owner_id = {CURRENT_USER_ID}() OR {_SEES_GROUP})"
        )
    )

    # System merchants are seeded by the migrator, so the app role can only write
    # its own personal or group merchants
    scoped = f"(owner_id = {CURRENT_USER_ID}() OR {CAN_ACCESS_GROUP}(group_id)) AND NOT is_system"
    connection.execute(text(f"CREATE POLICY merchants_insert ON public.merchants FOR INSERT WITH CHECK ({scoped})"))
    connection.execute(text(f"CREATE POLICY merchants_update ON public.merchants FOR UPDATE USING ({scoped}) WITH CHECK ({scoped})"))
    connection.execute(text(f"CREATE POLICY merchants_delete ON public.merchants FOR DELETE USING ({scoped})"))
    connection.execute(text(f'GRANT {APP_TABLE_PRIVILEGES} ON public.merchants TO "{APP_DB_USER}"'))


def _secure_groups(connection: Connection) -> None:
    """Enable RLS on groups, read by their members, changed by their admins and deleted by their owner"""
    connection.execute(text("ALTER TABLE public.groups ENABLE ROW LEVEL SECURITY"))
    owns = f"owner_id = {CURRENT_USER_ID}()"
    administers = _in_set("id", ADMINISTERED_GROUP_IDS)

    # The read policy also accepts the direct owner check so a creator can read back
    # the group it just inserted, before the access helper can observe the new row in
    # the same INSERT ... RETURNING statement
    connection.execute(text(f"CREATE POLICY groups_read ON public.groups FOR SELECT USING ({owns} OR {CAN_ACCESS_GROUP}(id))"))
    connection.execute(text(f"CREATE POLICY groups_insert ON public.groups FOR INSERT WITH CHECK ({owns})"))
    connection.execute(text(f"CREATE POLICY groups_update ON public.groups FOR UPDATE USING ({administers}) WITH CHECK ({administers})"))
    connection.execute(text(f"CREATE POLICY groups_delete ON public.groups FOR DELETE USING ({owns})"))
    connection.execute(text(f'GRANT {APP_TABLE_PRIVILEGES} ON public.groups TO "{APP_DB_USER}"'))
    _fix_columns(connection, "groups")
