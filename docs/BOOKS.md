# Books (finance, phase 1)

Finance keeps the books; the directors read them (Finance → **Books**; Director → Money → **Books**, or More → Books).
Code: `worker/src/ops/books*.js`, `public/lib/books-views.js`, `public/lib/xlsx-read.js`. Tests: `worker/test/books.test.js`.

## What's in it

| Screen | What it does |
|---|---|
| Set up | Chart of accounts and budget codes. **Load the starting list** adds the 40 accounts and 44 codes (BB, SB, EX) from the December 2026 budget file. Codes and accounts are never deleted or reused: they are retired. Each stock code (BB/SB) can be linked to a drink, so drinks bought count against it. The opening balance (all the money the club had on a date) is set here. |
| Budget by code | Upload the Excel (.xlsx) or CSV budget, or type it in. Any sheet with a "Budget Code" column and an amount (or quantity × unit cost) is read in the browser, shown for checking, then saved. A saved budget **counts as approved by the directors** for that month (owner's rule). Every save is a new version; old versions are kept. Finance can move money between lines (the month's total never changes); every move is logged with a reason. |
| A night's sales | One trading night at a time (Friday and Saturday are separate nights). **From the app** fills in by itself (cash, MoMo and Paystack taken in the app, QR orders, tickets and tables at the club's share, tabs closed as owed). **Sold outside the app** is keyed by finance: cash, MoMo and POS, by drinks, tickets, tables and other. Paystack sales can't be keyed: they're always in the app, so nothing is counted twice. Every change is in the audit log. |
| Credit book | Credit sales (a sale on its night, not money received), part or full repayments (money received on the day paid), what's still owed. Tabs closed as owed in the app are listed too. |
| Drinks stock check | Opening and closing stock per drink, with cost and price. Bought and broken fill in from the stock records. Should have sold = opening + bought − broken − closing; at the selling price it is compared with the drinks sales recorded (app + keyed + credit). Gaps over GHS 50 or 2% are flagged. The next check's opening is the last check's closing. |
| Overview | Sales by channel (app vs keyed), by category, night by night and by event; money out; credit owed; **expected money** on a date. |
| The week | Friday and Saturday side by side: sales, app vs keyed, cash, MoMo, POS, app, credit, drinks, repayments, expenses, drinks bought. |

## Rules

- **Crates (owner, 9 Dec 2026):** big bottles (BB) are bought singly; small bottles (SB) come in crates of 24. Each stock code has *bottles per crate* (SB 24, BB 1; editable under Set up). Budget quantity and unit cost for a code are per crate, and the budget screen shows the bottles and the cost per bottle. The stock check counts bottles; finance can type crates (`3c` = 3 crates, `3c 5` = 3 crates + 5 bottles).

- **Expenses:** once a month has a budget by code, every expense names its budget line. Inside the line and the month's total it counts at once; over either it waits for a **director** (finance can't approve it, whatever the amount). Drinks lines (BB/SB) are recorded as stock bought, not expenses. Months without a budget by code keep the old per-expense limit.
- **Expected money** = opening balance + money received from sales (not credit) + credit repaid − expenses − drinks bought, from the day after the opening date. Always shown as *not checked against the bank* until reconciliation exists (a later phase).
- Each expense stores its budget code and GL account, so the double-entry ledger (a later phase) can post past entries without re-keying.

## Data

`fin_accounts`, `fin_codes`, `fin_budgets/{YYYY-MM}`, `fin_budget_versions/{month}__v{n}`, `fin_budget_moves`, `fin_days/{date}`, `fin_credit`, `fin_stockchecks`, `fin_settings/main`. Expenses gain `budgetCode`, `glCode`, `overBudget`.

## Open points for the owner and the accountant

- EX-16 (free cocktails) pointed to account 6130, which isn't in the chart; **owner confirmed (9 Dec 2026): it stays on 5020** (complimentary stock).
- The accountant should validate the chart before the ledger is switched on.
- Later phases: requisitions, bank/MoMo/cash reconciliation, the full ledger and statements.
