"""Email change link lifetime and the caps on how often one account asks for a change"""

import os

# A confirmation link only has to outlast the time to open a mailbox, and it decides which address an
# account signs in with, so it is as short-lived as a password reset link
EMAIL_CHANGE_TOKEN_EXPIRE_SECONDS = 15 * 60

# Caps on email change requests per account, one over a rolling day and one over a rolling 30 days.
# Every accepted request can mail an address the account names, so the caps bound how much mail one
# account can send to addresses it does not own
EMAIL_CHANGE_DAILY_LIMIT = int(os.getenv("EMAIL_CHANGE_DAILY_LIMIT", "3"))
EMAIL_CHANGE_MONTHLY_LIMIT = int(os.getenv("EMAIL_CHANGE_MONTHLY_LIMIT", "10"))
