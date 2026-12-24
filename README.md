# Landschaft CRM

An internal CRM for a landscaping company that does garden **design**, site
**execution**, and ongoing **maintenance**. It runs on Supabase (Postgres,
Auth, Storage and Realtime) with a React single-page app, and keeps an offline
demo mode with sample data for showing the product.

Built from the client's structure document (`landschaft_crm_strudcture.pdf`).

## Running it

The app runs in one of two modes:

| Mode | Data | Sign-in | Start it with |
|---|---|---|---|
| **Live** | Supabase, shared by everyone | Username + password | `npm run dev` with `.env.local` set |
| **Demo** | Sample data in this browser only | Pick anyone from the account menu | `npm run dev:demo` |

```bash
cd frontend && npm install
npm run dev:demo        # offline demo, http://localhost:5173
```

The live project's URL and publishable key are in `frontend/.env.production`,
which every production build reads — Vercel's included. For local development
copy them to `frontend/.env.local` (see `frontend/.env.example`), then
`npm run dev`. A build with neither the Supabase settings nor demo mode shows
a "Not configured" screen rather than running against nothing.

## Going live

1. **Database.** Apply `supabase/migrations/*.sql` to the Supabase project
   (SQL editor, or `supabase db push`). It creates one table per collection,
   row-level security on every table, the triggers that guard roles, pay and
   Settings, and the private `files` bucket for photos and documents.
2. **Functions.** Deploy all four with JWT verification off
   (`supabase functions deploy staff-accounts --no-verify-jwt`, and the same for
   `client-portal`, `plants` and `push`). `staff-accounts` checks the caller's token itself; it is
   how admins create logins. `client-portal` serves the client links (below),
   whose callers have no login at all. `plants` reads plant lists from the
   plants app for BOQs and quotations; it needs the plants app's login saved as
   secrets — see *Plants from the plants app* below. `push` sends notifications
   (see *Push notifications* below); it needs no secrets.
3. **Auth settings** (Supabase → Authentication): turn **off** "Allow new users
   to sign up" — staff logins are created by an admin, never by sign-up.
4. **Hosting.** `frontend/vercel.json` serves the SPA on Vercel. The build
   takes the project URL and publishable key from `frontend/.env.production`
   (both are public by design); variables set in Vercel override it, e.g. to
   point a preview at another project. Never put the service-role key in the app.
5. **First admin.** Open the app. While the database has no logins at all, the
   sign-in page offers **Set up Landschaft CRM**: it creates the first Super
   Admin. The default Settings and permission matrix are saved on that first
   sign-in. Everyone else gets a login from **Employees → (person) → Login**.

### Logins

Staff sign in with a **username** and password. Supabase Auth keys every login
by email, so each username stands for `<username>@users.landschaft.invalid` —
a domain reserved never to receive mail. There is no "forgot password": an
admin sets a new one from the person's Login section. Only people who can edit
Employees can change a password, their own included (from the account menu). Logins made before usernames still sign
in with their email until an admin gives them a username from the same place.

### Client links

Two pages open without a login, from a link the team sends the client:

- **AMC report** (`/portal/amc/…`) — from an AMC contract's *Client report*
  button. The client sees every visit's work notes, issues found, photos and
  report documents, and when the next visit is due.
- **Requirement checklist** (`/portal/checklist/…`) — from a project's *Client
  Checklist* tab. The client fills in the Landscape Requirement Checklist
  (family, garden use, spaces, style, water, budget) and can come back to change
  it; the answers show on that tab.

The link's secret is stored on the contract or project and cleared by *Turn off
this link*. The `client-portal` function reads it with the service role and
returns only what that one link is for — no staff, money or other projects.

### How data moves

- On sign-in every collection the person may see is loaded into memory, so
  screens read it instantly, exactly as the prototype did.
- Each change is saved in the background. A change waiting to go out is kept on
  the device (IndexedDB), so a foreman with no signal loses nothing: it sends
  when the connection returns, even after the app was closed. The header shows
  *Saving…*, *Offline · n waiting*, or the reason a change was refused.
- Only the fields a person changed are sent, and the database lays them on its
  current copy (`save_records`), so two people changing different fields of the
  same record both keep their change. The same field: the last save wins. A
  record someone deleted meanwhile stays deleted, and the person whose changes
  to it were waiting is told.
- A copy of the data is kept on the device, so the installed app opens with no
  connection on what it last loaded (the header says *Offline · from …*) for up
  to a week, then catches up once the server answers. It is the signed-in
  person's own copy and is removed on signing out or when their access ends.
- Photos taken with no signal stay on the record until it is sent, and are
  uploaded to the files bucket just before.
- Other people's changes arrive live (Supabase Realtime).

### Who can reach what

The database enforces the same rules as the screens, so the public key alone
reaches nothing:

- Only a signed-in employee with an active login sees any data.
- Foremen read only what the field app needs, and write only their own daily
  reports, issues, remarks and profile.
- Pay records: your own, or everyone's for Accounts and Employees managers.
- Only a Super Admin or the CEO can give anyone either of those two roles.
  Nobody can change their own role, department, reporting line or salary.
- Settings and the permission matrix need *Settings → edit*. Adding a worker
  skill or a holiday is the one exception, and it touches nothing else.
- Photos and documents sit in a private bucket and open through links that
  expire within the hour.

## Two things drive the whole design

**1. Design and Execution are optional modules on one project.**
A project is Design Only, Execution Only, or Design + Execution, and carries
only the phases actually sold. Progress is computed from whichever modules
exist, so a design-only project is never penalised for having no site work.

The three worked examples from the document are seeded so you can check the
arithmetic against their own numbers:

| Project | Phases | Overall |
|---|---|---|
| Residence Landscape Design (design only) | 100 / 80 / 0 / 0 | **45%** |
| Villa Landscape Execution (execution only) | 100 / 65 / 0 | **55%** |
| Resort Landscape (both) | design 100, execution 65 | **82%** |

Maintenance is tracked and displayed but sits outside the percentage — it only
begins after handover.

**2. The foreman is a restricted, mobile-first user.**
Site foremen get `MY SITES → SELECT SITE → DAILY WORK REPORT` and nothing else.
They cannot reach the rest of the CRM; navigating to `/projects` as a foreman
redirects back to the field app.

## Walking the demo

In demo mode there is no login. Use the **account menu** in the top-right to
view the app as anyone in the org chart.

A good demo path:

1. **Shakir** (foreman) → My Sites → *Panampilly Nagar, Kochi* → fill the report.
   Ticking workers sets the headcount; 10:00 and 15:40 gives 5h 40m
   automatically. Enter an issue other than "Nothing", attach a photo, submit.
2. **Jidhin** (Execution PM) → the dashboard's *Pending Reports* has gone up and
   the issue appears under *Open Issues*. Open the report and **Approve** — the
   Next Day Plan lines become tasks due tomorrow, and the pending count drops.
   Or **Send Back** with a note.
3. **Shakir** again → the site card shows *Sent Back* with the reviewer's note,
   and the report is editable once more.
4. **Ashfaq** (CEO) → *New Project*. Tick Execution, then MEP, and watch
   Irrigation / Electrical / Drainage appear. The project detail then shows only
   the phases you selected.

## Departments, clients and people

Added after the client's first review of the prototype:

- **AMC is its own department.** It has its own sidebar section (Contracts,
  Visit Schedule, Renewals) instead of sitting under Execution. The old
  `/execution/maintenance` link redirects to `/amc`. Its foremen, Manoj and
  Chandran, sit in it; Thameem heads it alongside Execution.
- **CEO dashboard** shows Design, Execution and AMC as three separate boxes.
  Below them are money owed, approvals and the CEO's own consultations.
- **CEO Consultations** (`/consultations`) is visible to every role. Anyone can
  book a slot on a Monday-to-Saturday, 9:00–18:00 diary. Clashes are refused.
  Only the CEO's office can mark a consultation completed. The person who booked
  it can cancel their own booking.
- **Client details** (`/crm/clients/:id`) has these tabs:
  - **Work History** draws one timeline from leads, site visits, tasks, daily
    reports, AMC visits, payments and resolved clarifications.
  - **Receivables & Follow-ups** shows balances, payment requests,
    transactions and a payment follow-up log.
  - **One tab per department** (Design, Execution, AMC, Accounts) holds that
    department's client clarifications, attachments and internal team chat.
- **Phone and WhatsApp are separate numbers.** A "same as phone" tick mirrors
  the phone into WhatsApp. Clients and employees both use this.
- **Employee details** (`/employees/:id`, or *My profile* in the role switcher)
  has these tabs:
  - **Profile**: photo, personal details and family details.
  - **Works**: tasks, projects, reports, site visits and bookings.
  - **Attendance**: a monthly calendar. Managers click a day to change it.
  - **Role in Company**: role, department, reporting line, extra
    responsibilities and system access.

  Personal and family fields start blank in the seed. The names come from the
  client's real org chart, so the prototype does not invent personal details
  for them.

## Second review round

- **Sidebar shows main sections only.** Sub-pages (Leads / Clients / Site Visits,
  Concept / 3D / Civil / BOQ, and so on) appear as tabs at the top of each section.
- **Roles & Permissions** in Settings: tick View / Create / Edit / Delete per
  module for each role. View controls the sidebar and blocks the URL; the other
  three control which buttons appear. Super Admin is always full; foremen stay
  in the field app.
- **Create, edit and delete** for employees, execution workers, clients, leads,
  site visits, tasks and BOQs / quotations, with a confirm step before deleting.
- **Tasks** gain an *All Tasks* view, a time filter (today, this week, this
  month, overdue, custom range) plus project / assignee / priority filters, and
  drag-and-drop on the Task Board.
- **Site photos twice a day.** The foreman's report has separate Morning and
  Evening photo sections; when photos are mandatory, both are required.
- **Gallery** (`/gallery`) shows every project's daily photos in one window,
  filtered by project, day or date range, and session. Each project also has a
  *Site Photos* tab.
- **Execution worker detail pages** (`/employees/workers/:id`) cover profile,
  day rate, attendance calendar, sites worked, work history and AMC visits.
- **Attendance** is one register for employees and workers: mark P / H / L / A
  with time in, time out and overtime for the day; a month grid with totals;
  click a date to make it a holiday. Workers fill in from the daily reports.
- **Anees** carries the designation *Co-Founder & Design Director*. Any
  employee can be given a designation.
- **Calendar** has tick-box filters per event type and an "only mine" option.
- **CEO consultations** can be postponed to a free slot with a reason; the
  history is kept.
- **BOQ & Quotation** follow the project type: Design only → BOQ, Execution
  only → Quotation, Design + Execution → both. Each project has a checklist tab.
- **Map location** on project creation (OpenStreetMap; search, click or use
  the device location). The project page shows the pin and a Google Maps link.

The data version moved to v3, so earlier browser data is replaced by the new
seed on first load.

## Third review round

- **Logo.** The company mark (`public/logo.svg`) appears in the sidebar, the
  foreman app header and the browser tab (`public/favicon.svg`).
- **Photo compression on upload.** Foreman photos are shrunk on the phone
  before they are saved: longest side 1600 px, and quality stepped down until
  each photo is under 300 KB. Both limits are set in Settings → Daily Work
  Report. The report shows the saving, e.g. "4.2 MB → 220 KB".
- **Project remarks.** A WhatsApp-style chat on every project (*Remarks*
  tab). It has day dividers, replies that quote the message, photo
  attachments, emoji and unread counts. Foremen reach the same thread for
  their sites from the field app.
- **Client picker** on New Project. Search clients, turn a won lead into a
  client on the spot, or add a new client without leaving the form.
- **Leads get a WhatsApp number**, with the "same as phone" tick box clients
  already had. It carries over when the lead becomes a client.
- **AMC as a project service.** New Project offers Design, Execution and AMC,
  and a project can be AMC only. Ticking AMC opens the contract section:
  term, value, team, scope, and how often the site is visited. The interval
  can be weekly, fortnightly, monthly, quarterly, or every N days, weeks or
  months, with reminders N days before each visit and before renewal.
- **AMC calendar and reminders** (`/amc/calendar`). Each contract's repeat
  visits appear on a month calendar, colour-coded per contract. A reminders
  panel lists visits inside their reminder window, overdue visits and
  renewals due. Visits can be marked done or moved, and moving one keeps the
  rest of the schedule. Each contract's schedule can be changed from the AMC
  section. The main Calendar and the CEO dashboard read from the same schedule.
- **AMC Projects** tab under Projects.
- **Foreman app** now has a bottom tab bar with five screens:
  - *Sites*: today's reports and the site remarks.
  - *Works*: past reports by month and site.
  - *Attendance*: their own month.
  - *Pay*: salary earned so far from attendance, payments, advances, TA and
    the balance due.
  - *Profile*: edit contact details and photo, and call or WhatsApp their PM.
- **Staff pay.** Employee and worker pages have a *Payments* / *Wages* tab
  for recording salary, wages, advances, TA, bonus and deductions. Earnings
  are worked out from attendance: monthly salary pro rata, or the day rate.

The data version moved to v4, so browser data is replaced by the new seed on
first load. The sample salaries and wage payments for the foremen and site
workers are invented for the demo.

## Fourth review round

- **Refreshing on Vercel no longer 404s.** `frontend/vercel.json` rewrites
  every path to `index.html`, so a deep link such as `/projects/p3` loads
  the app and the router shows the page. The Vercel project's root directory
  must be `frontend`.
- **Dashboard time filter.** Every dashboard has Today · Week · Month · Year.
  Leads, new business, money received, reports, worker-days, tasks, AMC
  visits and consultations follow the period. Standing figures such as
  receivables and the review queue stay as they are today.
- **Projects map** (`/projects/map`, the Map tab under Projects). Every
  pinned site on one map, filtered by service, status, manager, client,
  delayed only, or search. Pins are coloured by status or by service.
  Clicking a pin shows the project with a directions link. Projects without
  a pin are listed so they can be pinned.
- **Reports** filter by period:
  - presets: today, week, month, last month, quarter, year, all time
  - or a custom date range.

  They also filter by service, project status, manager, client and lead
  source. **Export to Excel** downloads one `.xlsx` with the sheets Summary,
  Projects, Payments, Leads, Daily Reports, Tasks, AMC Visits and Foremen,
  all with the same filters and with real dates and amounts.
- **Client import from Excel** (Clients → Import from Excel). The modal:
  - offers a template to download
  - reads `.xlsx` or `.csv`
  - recognises common column titles (Name/Customer, Phone/Mobile,
    Address/Location…)
  - checks every row and flags duplicates against existing clients before
    anything is saved.

  **Export** downloads the client list.
- **Calendar reminders.** *Add reminder* on the calendar (and on any day),
  with a time and a repeat (daily, weekly, monthly or yearly, optionally
  until a date). A reminder can be for yourself, chosen people or everyone,
  and can be tied to a project. Repeats are ticked off one date at a time.
  The bell in the header shows today's and missed reminders on every page.

## Fifth review round

- **Project code** is a field of its own. New Project suggests the next code in
  the LS-year-number series. You can type your own code instead, and a code
  already in use is refused. *Edit details* on the project's Overview changes
  it later, along with the name, type, area, status, site, manager, dates and
  value.
- **Project type**: Residential, Commercial, Hospitality or Institutional.
  - It is required on New Project.
  - It shows as a badge on the project, as a column and filter on the project
    lists, and as a filter on Reports, where *Portfolio by Project Type* groups
    by it.
  - The Design / Execution / AMC mix is now labelled **Services**.
- **Site area** in sq ft, sq m, cents or acres.
- **Client documents received.** Each project has a checklist of what the
  client hands over:
  - 3D model (SketchUp)
  - contour drawing (CAD)
  - presentation (PDF)
  - architectural drawings: floor plans, sections and elevations
  - site photos

  Each item is Pending, Received (with the date, who logged it and a note) or
  Not needed. Tick what is already in hand on New Project; the rest is on the
  project's *Client Documents* tab, where files can be attached. Attached
  files also appear under Documents and on the client's department tab.
- **Task done notes.** Moving a task to Done, from the list, the board or the
  project, asks what was done. The note shows under the task and goes into the
  history and the weekly report.
- **Task reassign.** The ⇄ button on a task, or a new assignee in the task
  form, hands the task over with an optional reason. Each task's form shows
  its own history.
- **Project history** (*History* tab on every project). One timeline, which can
  be filtered, of:
  - reassignments with their reasons
  - tasks created, done (with their notes), reopened or deleted
  - project edits, field by field
  - documents received
  - site reports, AMC visits, quotations and payments

  Task events are logged as they happen, so they stay in the history after a
  task is deleted.
- **Weekly task report** (*Weekly report* on every task page, and under
  Reports). Pick a Monday-to-Sunday week and download an Excel workbook with
  these sheets:
  - Summary
  - By Person
  - Done This Week, with the done notes
  - Due This Week
  - Open at Week End
  - Reassignments, with reasons

  It follows the page's project, person and priority filters.
- **Weekly attendance & payout** (Attendance page, and under Reports). Choose
  employees, workers or everyone. The workbook has these sheets:
  - Summary
  - Attendance: P / H / L / A for each day, with totals, hours and overtime
  - Daily Detail
  - Payout
  - Payments

  How the payout is worked out:
  - Earned is the day rate per day worked, or the monthly salary spread over
    the month's working days.
  - Net payable is earned less the salary or wages, advances and deductions
    paid in the week.
  - Pay for an earlier month, such as last month's salary paid in the first
    week, is listed separately and not set against the week.
  - Payout sheets appear only for people who can see pay (Accounts, or
    Employees edit).

Browser data stays on v4. Seeded projects saved before this round pick up their
type, area and documents from the seed, so nothing entered earlier is lost. The
seeded areas, received documents, done notes and hand-overs are invented for the
demo.

## Company structure v2

The client's revised hierarchy (`landschaft_company_hierarchy_revised_v2.pdf`)
replaced the seeded people with the confirmed structure:

- **Every employee carries their confirmed designation**, e.g. *Head of
  Execution & Maintenance*, *Senior Designer* (Musthafa, now spelt as in the
  document), *Design Intern*, *Accounts Manager*, *Accountant*.
- **Rohith, the one Site Supervisor**, reports to Jidhin, and all five foremen
  report to him. Foremen can't have people reporting to them in the app, so he
  signs in to the office app with the Execution PM's access. Approving daily
  reports stays with Jidhin by practice.
- **Execution foremen** are Shakir, Vishnu and Shadil. They replace the names
  from the CRM document's example report table and keep their sites and history.
- **AMC foremen** Manoj and Chandran are in the AMC department. An AMC team
  is picked from the AMC department's staff as well as the site workers, so
  they go on visits as themselves, with no worker record of their own.
- **Workers**: the 15 planters, plus one on long leave. Their names are invented
  for the demo; the document doesn't give them.

The data version moved to v5, so browser data is replaced by the new seed on
first load.

## Document links

Wherever a document can be uploaded, a link can be added instead, for a file
kept on Google Drive, Dropbox or OneDrive, or one too big to upload:

- a project's *Client Documents* tab, beside each item's attach button
- a client's department *Attachments*
- an AMC visit report, which the client sees on their report link

Paste the link and, if you like, a name. Left blank, the name is made from the
link: *Google Drive folder*, say, or the file name in a Dropbox link. Links
are listed with the uploaded files and open in a new tab, and on the Client
Documents tab adding one marks the document received, as a file does. Drive
decides who may open a link, so share one the client will see as *Anyone with
the link*.

## BOQ & Quotation documents

BOQs and quotations are built in the CRM, section by section, after the
company's own quotation (the Ashraf residence quotation), and print as A4 pages
in the same design: cover with the letter, Bill of Quantities, summary, terms,
work procedure, payment schedule, work schedule, bank details and the client's
acceptance.

**Which document a project carries** follows its services:

| Services | Document | Each item shows | Plan image per area |
|---|---|---|---|
| Design only | BOQ | item, dimension, quantity, unit | yes |
| Design + Execution | BOQ | item, dimension, quantity, unit | yes |
| Design + Execution | Quotation | item, dimension, quantity, unit, rate, amount | yes |
| Execution only | Quotation | item, dimension, quantity, unit, rate, amount | no |

A BOQ is quantities and specifications; a quotation is the BOQ priced. An AMC-only
project is priced on a quotation of visits. Hardscape is laid out **area by area**:
each area has its heading, its plan image, then the stones and items laid there.

- **Where:** a project's *BOQ & Quotation* tab (New BOQ / New quotation), or
  Accounts → BOQ & Quotations. Each document opens in its own editor
  (`/projects/:id/commercial/:docId`) and saves as you type, like the rest of the app.
- **Sections:** plants · hardscape areas · project management, planting, soil
  preparation & logistics · discount and grand total · payment schedule · terms ·
  scope and work procedure · work schedule · bank details · client acceptance.
  Each can be left out of a document; a BOQ never carries prices, a payment
  schedule or bank details.
- **A quotation from the BOQ:** on a Design + Execution project, *Make a
  quotation from this BOQ* copies its plants, areas, plans and quantities, ready
  for rates. *Duplicate as a new draft* makes a revision.
- **Status:** marking a document Sent or Accepted ticks the matching steps of the
  project's checklist. An accepted document is locked until its status is
  changed back.
- **Printing:** *Preview & print* lays the document out as A4 pages, with table
  headings repeated on each page and the pages numbered; *Print / Save as PDF*
  prints it or saves it as a PDF named after the document.
- **Wording:** Settings → *BOQ & Quotation Documents* holds the company and bank
  details, the cover letters, management lines, payment stages, terms and work
  procedure every new document starts from. A document keeps its own copy.
- **Who:** Accounts handle both. A BOQ is also the design team's (Design
  create / edit), a quotation the execution team's (Execution create / edit).

No database change is needed: documents live in the existing `quotations`
table, which stores each record as JSON. Older flat quotations are read as
management lines.

### Plants from the plants app

Plants are chosen, sized and priced in the plants app (plants.landschaft.in),
never in the CRM. A document's *Plants* section finds the plants-app project
**matching the CRM project by name** (and client and site), marks the best
match, and lets you search for and pick another. The link is kept on the
project, and the plant list is copied onto the document — grouped by category
with photo, botanical name, height / size, quantity, unit and rate — so a
document sent to a client does not change under it. *Fetch again* takes the
current list; the editor says when the plants app has changed since.

The plants app's API accepts browser calls only from its own site and takes a
single admin login, so the CRM reads it through the `plants` Edge Function,
which holds that login as secrets and calls the API server to server:

```bash
supabase functions deploy plants --no-verify-jwt
supabase secrets set PLANTS_API_USERNAME=<plants app admin username> PLANTS_API_PASSWORD=<its password>
# Optional; this is the default:
supabase secrets set PLANTS_API_URL=https://api.landschaft.in
```

Without the CLI, add the same secrets in the Supabase dashboard under
*Edge Functions → Secrets*. No redeploy is needed after setting them.

Only signed-in office staff can call it, and it only reads. Until it is deployed
and its secrets are set, the *Plants* section says the link is not set up; the
rest of the document works. In the demo, a few sample plants-app projects stand
in for it, among them the Ashraf residence list, so the demo's *Residence*
project (Ashraf, Kondotty) reproduces the company's quotation: plants
₹2,85,800, hardscape ₹3,61,740, management ₹43,000, grand total ₹6,90,540.

The data version moved to v6, so browser data is replaced by the new seed on
first load.

## Push notifications

What the header bell shows also reaches the device's notification panel, with
the CRM open or closed: Windows, macOS and Android in Chrome, Edge, Firefox or
Safari, and iPhone/iPad once the CRM is added to the Home Screen (iOS 16.4+;
iOS never allows it in a Safari tab). Each person turns it on per device from
the bell panel (**Turn on**, which sends a test); signing out turns it off on
that device so the next person does not get their notifications.

- **Reminders** at their time on the day, or 9:00 AM when they have none.
  Hand-off notices (new task, payment due…) go out within a minute.
- **Site visits** at 8:00 AM on the day the reminder opens, and at 8:00 AM on
  the day of the visit.
- **Consultations** at 6:00 PM the day before and an hour before they start.

Times are India time. Something whose time came earlier today still goes out
until midnight; nothing is sent twice.

How it works: the browser subscribes with the CRM's public key and registers
the device (`push_subscribe`, table `push_subscriptions`). pg_cron calls the
`push` function every minute; it works out what is due
(`supabase/functions/push/schedule.ts`, kept in step with the bell) and sends
standard Web Push, encrypted and signed with plain WebCrypto
(`webpush.ts`). The key pair is made by the function on its first run and kept
in Vault with the cron secret, so there is nothing to configure. The service
worker (`frontend/src/sw.js`) shows the notification and opens the right page
on a tap. It needs the built app, so it is not available in `npm run dev` or
the demo.

## What the document asked to keep configurable

These live in **Settings** rather than being hard-coded:

- **Design payment split** — defaults to 50/20/15/15, with the 25/25/25/25
  alternative as a preset. Any combination totalling 100 is accepted.
- **TA** — kept as the client's own term. Foremen record distance per worker;
  no amount is calculated until a rate per km is set. Off by default, because
  the document deliberately does not define the calculation.
- **Photos** — mandatory or optional on the daily report.
- **Free maintenance period** — one month by default, before AMC begins.

Overtime for execution workers and foremen is worked out from their times: a day
that runs longer, from time in to time out, than the working day in Settings
(8 to 5, so 9 hours) is overtime past that point. The hours and the rate are in Settings → Overtime, and a change counts from the day
it is saved. The office can set a figure by hand in the attendance register.

## Deliberately absent

Materials, Inventory, Purchasing and Vendors were removed by the client and
appear nowhere. There is no client login — internal employees only.

## Structure

```
supabase/
├── migrations/   tables, row-level security, guards, storage bucket
└── functions/    staff-accounts — first admin, create / rename / reset / switch off logins
                  client-portal — the AMC report and requirement checklist links
                  plants — plant lists from the plants app, for BOQs and quotations
frontend/src/
├── domain/       types, roles + permissions, defaults, progress, finance, formatting
├── api/          client.ts is the seam every page writes through; storeAdapter.ts holds the behaviour
├── data/         the in-memory store, Supabase sync, file storage, and the demo loader
├── lib/          the Supabase client
├── mock/         sample data for the demo (loaded only in demo mode)
├── shells/       AdminShell (desktop CRM) and FieldShell (foreman mobile)
├── components/   progress, repeaters, worker picker, photo grid, shared UI
└── pages/        one folder per navigation section, plus auth (sign-in screens)
```

In demo mode everything lives in the browser (`localStorage`), and **Settings →
Reset demo data** restores the sample data.
