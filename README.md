<!-- markdownlint-disable MD033 -->
<!-- markdownlint-disable MD041 -->
<div align="center">
  <img src="docs/logo.png" alt="Lumina Finance logo" width="115">
  <h1>Lumina Finance</h1>
</div>

<p align="center">
  <a href="https://demo.luminafinance.co"><img alt="Live demo" src="https://img.shields.io/badge/Live%20demo-Try%20it-white?style=flat&logo=data%3Aimage%2Fsvg%2Bxml%3Bbase64%2CPHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjI0MCAxNDAgNjgwIDc5MCI%2BPHBhdGggZmlsbD0iI2ZmZiIgZD0iTTI5MCAxODZIMzM0QzQyNiAxODYgNDk5IDI1OSA0OTkgMzUxVjQ4NkM0OTkgNzAwIDQxOCA4NzggMzAwIDg3OEgyOTBaTTg3MiA2MDBDNzE0IDYwNiA1NDIgNjkwIDM5NiA4NzhINjI4Qzc2MiA4NzggODcyIDc3MiA4NzIgNjQ2WiIvPjwvc3ZnPg%3D%3D&labelColor=6B7F5C"></a>&nbsp;&nbsp;
  <a href="https://docs.luminafinance.co"><img alt="Documentation" src="https://img.shields.io/badge/Docs-docs.luminafinance.co-white?style=flat&logo=docusaurus&logoColor=white&labelColor=C9A96A"></a>&nbsp;&nbsp;
  <a href="https://www.reddit.com/r/LuminaFinance/"><img alt="Reddit community" src="https://img.shields.io/badge/Reddit-r%2FLuminaFinance-white?style=flat&logo=reddit&logoColor=white&labelColor=FF4500"></a>&nbsp;&nbsp;
  <a href="https://hub.docker.com/r/luminahq/lumina-finance"><img alt="Docker Pulls" src="https://img.shields.io/docker/pulls/luminahq/lumina-finance?label=Docker%20Pulls&style=flat&logo=docker&logoColor=white&labelColor=2496ED&color=white"></a>&nbsp;&nbsp;
  <a href="https://github.com/Lumina-Finance/lumina-finance"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/Lumina-Finance/lumina-finance?label=GitHub%20Stars&style=flat&logo=github&logoColor=white&labelColor=181717&color=eac54f"></a>
</p>

<p align="center">
  <a href="https://github.com/sponsors/Lumina-Finance"><img alt="Sponsor on GitHub" src="https://img.shields.io/badge/GitHub%20Sponsors-Sponsor-white?style=flat&logo=githubsponsors&logoColor=white&labelColor=EA4AAA"></a>&nbsp;&nbsp;
  <a href="https://www.buymeacoffee.com/lumina.finance"><img alt="Buy Me a Coffee" src="https://img.shields.io/badge/Buy%20Me%20a%20Coffee-Donate-white?style=flat&logo=buymeacoffee&logoColor=black&labelColor=FFDD00"></a>
</p>

<!-- markdownlint-enable MD033 -->

Lumina Finance is a self-hosted personal finance app that helps you understand your spending behaviour, track expenses, and set budgets while keeping you in control of your data.

If Lumina Finance looks useful to you, star it on GitHub so more people can find it, and join [r/LuminaFinance](https://www.reddit.com/r/LuminaFinance/) to ask questions, share feedback and discuss releases.

<!-- markdownlint-disable MD033 -->
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/hero_dark.png">
  <img alt="Lumina Finance shown on desktop, tablet, and mobile" src="docs/screenshots/hero_light.png">
</picture>

<p align="center">
  <a href="https://demo.luminafinance.co">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/demo_button_dark.svg">
      <img alt="Try the demo" src="docs/demo_button_light.svg">
    </picture>
  </a>
</p>
<!-- markdownlint-enable MD033 -->

## Features

Lumina Finance gives you one place to track accounts, transactions, budgets, and financial trends while you keep your data under your control.

- **Accounts** - Lumina Finance helps you track cash, credit, savings, and every other account type, with a detailed view and balance history for each. You can group accounts by institution or account type and add notes to each one. Archived accounts can be hidden when you don't need to see them.
- **Multi-currency** - Exchange rate conversions help you follow accounts and activity in different currencies across dashboards, budgets, runway, and insights.
- **Transactions** - You can add transactions and organize them with merchants, categories, tags, and notes to keep your records clear. Keyboard shortcuts let you add a transaction without touching the mouse. Refunds can be linked to the expense they repay, and the list can be exported as a CSV file.
- **Imports** - CSV files and OFX or QFX bank statements bring in new transactions from your bank as you go, several files at a time, and statements skip the transactions you've already imported.
- **Migration** - Migrators help you move your whole history over from Firefly III or Actual Budget in one go, from a page of their own in settings.
- **Tax-advantaged accounts** - Accounts with the same tax-advantaged structure can be grouped together, helping you track their contribution and withdrawal limits in one place.
- **Budgets** - Recurring and one-time budgets help you compare your spending against the amounts you set for each category. Their history stays available after you archive them.
- **Dashboard** - The dashboard brings your net worth, credit usage across the cards you choose, spending compared with the previous period or your average, savings rate, recent activity, and top budgets together in one beautifully presented view.
- **Runway** - The runway view estimates how many months the accounts you choose could cover your spending if your income stopped.
- **Insights** - Cash flow reports, income and expense breakdowns, and merchant patterns help you understand your finances, alongside trends in your net worth and savings rate.
- **Account security** - Two-factor authentication protects your sign-in through an authenticator app or passkeys, with recovery codes as a fallback. Email password resets help you regain access if you forget your password.
- **Single sign-on** - You can sign in through your own OpenID Connect provider, or link it to an existing account and manage it from settings.
- **Self-hostable** - Running Lumina Finance locally with Docker keeps you in full control of your data.

### Importers

The importers add the transactions in files you already have, from the Transactions page or an account's page. The Quicken 3.0 (QIF) importer is in beta.

| Importer | Used for | Status |
|-|-|-|
| CSV | Everyday imports from your bank | |
| OFX and QFX | Everyday imports from your bank's statements | |
| Quicken 3.0 (QIF) | Moving over from Quicken 3.0 | Beta |

### Migrators

The migrators move your whole history over from another app, from the Migrate page in settings. They are in beta, and they are tested every week against each app's latest release.

<!-- markdownlint-disable MD033 -->
| Migrator | Used for | Status |
|-|-|-|
| Actual Budget | Moving over from Actual Budget | <a href="https://github.com/Lumina-Finance/lumina-finance/actions/workflows/actual-check.yml"><img alt="Actual Budget migration check" src="https://img.shields.io/github/actions/workflow/status/Lumina-Finance/lumina-finance/actual-check.yml?label=Weekly%20test&style=flat&logo=githubactions&logoColor=white"></a> |
| Firefly III | Moving over from Firefly III | <a href="https://github.com/Lumina-Finance/lumina-finance/actions/workflows/firefly-check.yml"><img alt="Firefly III migration check" src="https://img.shields.io/github/actions/workflow/status/Lumina-Finance/lumina-finance/firefly-check.yml?label=Weekly%20test&style=flat&logo=githubactions&logoColor=white"></a> |
<!-- markdownlint-enable MD033 -->

### Roadmap

This roadmap may change as Lumina Finance evolves based on user feedback, technical constraints, and project priorities.

<!-- markdownlint-disable MD033 -->
<details open>
<summary><b>Shipped</b></summary>

- [X] Insights tab for deeper reports and trends
- [X] Multi-currency support
- [X] Row-level security for per-user data isolation
- [X] Application security improvements and fixes
- [X] OIDC and WebAuthN support
- [X] Refunds linked to the expenses they repay
- [X] Migrators for Actual Budget and Firefly III, and an importer for Quicken (QIF)
- [X] Group accounts by institution or account type
- [X] Splitting transactions
- [X] Refunding transactions
- [X] Docs site
- [X] Bank sync support. We are always looking to add more. If you don't see the bank sync proivder that you are using, please feel free to open a feature request. Currently, we support:
  - SimpleFIN
  - Lunch Flow
  - Akahu
  - Enable Banking
  - Pluggy

</details>
<!-- markdownlint-enable MD033 -->

#### Near Term

In no particular order:

- [ ] I18n support (in progress; [#92](https://github.com/Lumina-Finance/lumina-finance/discussions/92), [#77](https://github.com/Lumina-Finance/lumina-finance/discussions/77))
- [ ] Goals and reserves ([#75](https://github.com/Lumina-Finance/lumina-finance/discussions/75), [#438](https://github.com/Lumina-Finance/lumina-finance/discussions/438))
- [ ] Plaid support (TBD)
- [ ] Support for envelope budgeting within the existing workflows
- [ ] Basic investment tracker (bring your own data)

#### Long Term

- [ ] Analysis tab for those who wants to dive deep into your spending data
- [ ] A native desktop app
- [ ] Android  and iOS apps
- [ ] A few quite ambitious features we are not quite ready to spoil yet :)

## Screenshots

Every page is fully optimized for desktop, tablet, and mobile.

<!-- markdownlint-disable MD033 -->

<p align="center">
  <img src="docs/screenshots/desktop/dashboard_light.png" alt="Screenshot of dashboard in light mode" width="49%">
  <img src="docs/screenshots/desktop/dashboard_dark.png" alt="Screenshot of dashboard in dark mode" width="49%">
</p>

<p align="center">
  <img src="docs/screenshots/desktop/accounts_light.png" alt="Screenshot of accounts page in light mode" width="49%">
  <img src="docs/screenshots/desktop/accounts_dark.png" alt="Screenshot of accounts page in dark mode" width="49%">
</p>

<p align="center">
  <img src="docs/screenshots/desktop/insights_light.png" alt="Screenshot of insights page in light mode" width="49%">
  <img src="docs/screenshots/desktop/insights_dark.png" alt="Screenshot of insights page in dark mode" width="49%">
</p>

<details>
<summary>More screenshots</summary>

<p align="center">
  <img src="docs/screenshots/desktop/account_details_light.png" alt="Screenshot of account details in light mode" width="49%">
  <img src="docs/screenshots/desktop/account_details_dark.png" alt="Screenshot of account details in dark mode" width="49%">
</p>

<p align="center">
  <img src="docs/screenshots/desktop/transactions_light.png" alt="Screenshot of transactions page in light mode" width="49%">
  <img src="docs/screenshots/desktop/transactions_dark.png" alt="Screenshot of transactions page in dark mode" width="49%">
</p>

<p align="center">
  <img src="docs/screenshots/desktop/budgets_light.png" alt="Screenshot of budgets page in light mode" width="49%">
  <img src="docs/screenshots/desktop/budgets_dark.png" alt="Screenshot of budgets page in dark mode" width="49%">
</p>

<p align="center">
  <img src="docs/screenshots/desktop/budget_details_light.png" alt="Screenshot of budget details in light mode" width="49%">
  <img src="docs/screenshots/desktop/budget_details_dark.png" alt="Screenshot of budget details in dark mode" width="49%">
</p>

<p align="center">
  <img src="docs/screenshots/desktop/transaction_import_light.png" alt="Screenshot of transaction import in light mode" width="49%">
  <img src="docs/screenshots/desktop/transaction_import_dark.png" alt="Screenshot of transaction import in dark mode" width="49%">
</p>

</details>

<!-- markdownlint-enable MD033 -->

## Self-hosting

<!-- markdownlint-disable MD033 -->
<a href="https://github.com/Lumina-Finance/lumina-finance/actions/workflows/pr.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/Lumina-Finance/lumina-finance/pr.yml?label=CI&style=flat&logo=githubactions&logoColor=white"></a>&nbsp;&nbsp;
<a href="https://github.com/Lumina-Finance/lumina-finance/actions/workflows/release.yml"><img alt="Docker Image Builds" src="https://img.shields.io/github/actions/workflow/status/Lumina-Finance/lumina-finance/release.yml?event=release&label=Docker%20Image%20Builds&style=flat&logo=githubactions&logoColor=white"></a>
<!-- markdownlint-enable MD033 -->

Lumina Finance runs with Docker Compose on a 64-bit host. Images are published for `linux/amd64` and `linux/arm64`.

To start a fresh instance with the example [compose file](docker/compose.yml) and [`.env`](docker/.env.example):

```sh
cd docker
cp .env.example .env
docker compose up -d
```

Set `DB_PASSWORD` in `.env` to a password of your own before the first start. The app is then available at `http://localhost:8080`. The [getting started guide](https://docs.luminafinance.co/self-hosting/getting-started/) covers the rest of the setup.

## Documentation

Setup, configuration and answers to common questions are on the docs site at [docs.luminafinance.co](https://docs.luminafinance.co):

- [Getting started](https://docs.luminafinance.co/self-hosting/getting-started/)
- [Setting instance URL](https://docs.luminafinance.co/self-hosting/instance-url/)
- [Email](https://docs.luminafinance.co/self-hosting/email/)
- [Automatic update checks](https://docs.luminafinance.co/self-hosting/update-checks/)
- [Closing registration](https://docs.luminafinance.co/self-hosting/closing-registration/)
- [Signing keys and JWKS](https://docs.luminafinance.co/self-hosting/signing-keys/)
- [Single sign-on](https://docs.luminafinance.co/self-hosting/single-sign-on/)
- [Encryption and hash keys](https://docs.luminafinance.co/self-hosting/encryption-keys/)
- [Database role passwords](https://docs.luminafinance.co/self-hosting/database-role-passwords/)
- [Fail2ban integration](https://docs.luminafinance.co/self-hosting/blocking-abuse/)
- [Environment variables](https://docs.luminafinance.co/self-hosting/environment-variables/)
- [FAQ](https://docs.luminafinance.co/self-hosting/faq/)

## DISCLAIMER

THIS APPLICATION IS PROVIDED “AS IS” AND “AS AVAILABLE,” WITHOUT WARRANTIES OF ANY KIND. THIS APPLICATION IS A SOFTWARE TOOL ONLY AND DOES NOT PROVIDE FINANCIAL, INVESTMENT, TAX, LEGAL, ACCOUNTING, OR OTHER PROFESSIONAL ADVICE. ANY CALCULATIONS, ESTIMATES, PROJECTIONS, SUMMARIES, OR OTHER OUTPUTS MAY BE INACCURATE OR INCOMPLETE AND SHOULD NOT BE RELIED ON AS A SUBSTITUTE FOR PROFESSIONAL JUDGMENT. YOU ARE SOLELY RESPONSIBLE FOR REVIEWING ALL OUTPUTS AND FOR ANY DECISIONS YOU MAKE. USE OF THIS APPLICATION IS AT YOUR OWN RISK.

## Support the project

Lumina Finance is fully bootstrapped. If you would like to support its development, please consider donating to the project.

<!-- markdownlint-disable MD033 -->
<a href="https://github.com/sponsors/Lumina-Finance"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/sponsor_dark.svg"><img alt="Sponsor on GitHub" src="docs/sponsor_light.svg" height="40"></picture></a>&nbsp;&nbsp;<a href="https://www.buymeacoffee.com/lumina.finance"><img alt="Buy Me a Coffee" src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" height="40"></a>
<!-- markdownlint-enable MD033 -->

You can also show your support by starring the project on GitHub!

---

<!-- markdownlint-disable MD033 -->
<div align="center">
  <a href="https://www.star-history.com/?repos=Lumina-Finance%2Flumina-finance&type=date&legend=top-left">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=Lumina-Finance/lumina-finance&type=date&theme=dark&legend=top-left&sealed_token=G8nGy5XJj7OX0x2gmytcpCaPGZQzG3mN10PijRfiU3ck66mFy916ZMC2lk6RQzPTVuxuLKDb5ludxBinqLypUB_C9dtNwIbulbsIOlnn8SU0iySjcHLZrA" />
      <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=Lumina-Finance/lumina-finance&type=date&legend=top-left&sealed_token=G8nGy5XJj7OX0x2gmytcpCaPGZQzG3mN10PijRfiU3ck66mFy916ZMC2lk6RQzPTVuxuLKDb5ludxBinqLypUB_C9dtNwIbulbsIOlnn8SU0iySjcHLZrA" />
      <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=Lumina-Finance/lumina-finance&type=date&legend=top-left&sealed_token=G8nGy5XJj7OX0x2gmytcpCaPGZQzG3mN10PijRfiU3ck66mFy916ZMC2lk6RQzPTVuxuLKDb5ludxBinqLypUB_C9dtNwIbulbsIOlnn8SU0iySjcHLZrA" />
    </picture>
  </a>
</div>
