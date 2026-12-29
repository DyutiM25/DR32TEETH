# DR32TEETH

My family runs a dental clinic, and I grew up watching patient records kept on paper. My brother and I built DR32TEETH with our own clinic in mind. It isn't used with live patients yet, and all demo data is fake.

Patients book visits online. Doctors record consultations and create PDF prescriptions and medical certificates. Admins approve doctors and see clinic totals.

**Try it:** [dr32teeth.netlify.app](https://dr32teeth.netlify.app)

1. Open the [login page](https://dr32teeth.netlify.app/login).
2. Click **patient demo** or **doctor demo**. You don't need an email address.
3. As the patient, book a visit. As the doctor, open today's list and start a consultation.

The server sleeps when nobody is using it, so the first load can take about a minute. The demo data resets every day. There is no admin demo, because admins can see real users' email addresses.

![Login page with an email field, and Patient Demo and Doctor Demo buttons below it](docs/images/login.png)

| Patient demo | Doctor demo |
|---|---|
| ![Patient dashboard with visit totals, upcoming appointments and past visits](docs/images/patient-dashboard.png) | ![Doctor dashboard with today's totals and the list of today's patients](docs/images/doctor-today.png) |

All names in these screenshots are fake.

## The double-booking bug

**Problem.** Two patients could book the same slot. The server checked that the slot was free, then saved the booking. When requests arrived together, they all passed the check before any of them was saved.

**Fix.** The database now decides. A partial unique index in PostgreSQL allows one active booking per doctor, date and time:

```sql
CREATE UNIQUE INDEX "appointment_active_slot_key"
    ON "appointment" ("doctorId", "appointmentDate", "startTime")
 WHERE "status" <> 'cancelled';
```

It is partial because it skips cancelled bookings, so a cancelled slot can be booked again. Patients who lose the race see "This slot was just taken" and a fresh list of times.

**Result.** This was a simulation on a local database: 10 trials, each with 50 fake patients requesting one slot at the same time.

| | Bookings accepted per trial |
|---|---|
| Before | 50 in nine trials, 7 in one |
| After | 1 in all ten trials |

Run it yourself with `npm run race` (see [Tests](#tests)). The [migration](backend/prisma/migrations/20261223120000_one_active_booking_per_slot/migration.sql) also cleans up old duplicates before it adds the index.

Here, two fake patients picked 10:00 on a local copy of the app. The other one booked it first, so 10:00 is gone from the list:

![Booking page saying "This slot was just taken. Please choose another time."](docs/images/slot-taken.png)

## Who can open patient records

| Who | Visit history | One consultation, prescription or certificate |
|---|---|---|
| Patient | Their own | Their own |
| Approved doctor | Patients who have a visit with them that isn't cancelled | Only from their own visits |
| Doctor waiting for approval | Only their own, as a patient | Only their own, as a patient |
| Admin | All | All |
| Not logged in | None | None |

**How it's enforced.** The server checks every request for these records in [patientAccess.js](backend/middleware/patientAccess.js) and refuses anything the rules don't allow. It reads the user's role and approval from the database each time, so a doctor who loses approval loses access right away.

**Tests that check it.** [patient-access.test.js](backend/test/patient-access.test.js) sends real requests as each kind of user. Before the fix, 17 of its 43 tests passed. Now all 43 do. [demo-login.test.js](backend/test/demo-login.test.js) checks that demo and real accounts can't see or book each other.

Login codes work once, expire after 5 minutes, and have limits on guesses and requests.

## Who built what

**Dyuti Mengji** ([@DyutiM25](https://github.com/DyutiM25)): this project was my idea, and I run it. I built the first version of the site, the public home page and the mobile layout, improved the email login, and deployed the app. Since December 2026 I've led the work on the double-booking and patient records fixes, demo login, login limits, tests and GitHub Actions, using [Claude Code](https://claude.com/claude-code).

**Dhanush Mengji** ([@mengji-dhanush](https://github.com/mengji-dhanush)), my brother, helped build the app.

## Built with

- **Website:** React, Vite and Tailwind CSS, on Netlify
- **API:** Node.js and Express, on Render
- **Data:** PostgreSQL on Neon, through Prisma
- **Login codes and limits:** Redis. Brevo sends the emails.
- **PDFs:** PDFKit

## Run it on your computer

You need Node.js 22, PostgreSQL and Redis, with PostgreSQL and Redis running.

1. Get the code and create a database:

   ```bash
   git clone https://github.com/DyutiM25/DR32TEETH.git
   cd DR32TEETH
   createdb dr32teeth
   ```

2. Create `backend/.env`. Change the database address if yours needs a username or password.

   ```bash
   PORT=3000
   DATABASE_URL=postgresql://localhost:5432/dr32teeth
   DIRECT_URL=postgresql://localhost:5432/dr32teeth
   REDIS_URL=redis://127.0.0.1:6379
   JWT_ACCESS_SECRET=any-long-random-text
   ```

3. Start the API:

   ```bash
   cd backend
   npm ci
   npx prisma migrate deploy
   npm run dev
   ```

4. In a second terminal, start the website:

   ```bash
   cd frontend
   npm ci
   npm run dev
   ```

Open http://localhost:5173 and use a demo login. To log in by email, also set `BREVO_API_KEY` and `EMAIL_FROM`.

## Tests

There are 120 tests: 114 for the API and 6 for the website. GitHub Actions runs them on every pull request, and they must pass before merging.

The API tests use a real PostgreSQL and Redis. They **empty the test database**, so they only run on a local one whose name ends in `_test`.

```bash
createdb clinic_test
cd backend
export TEST_DATABASE_URL=postgresql://localhost:5432/clinic_test
npm test
npm run race
```

For the website, run `npm test` in `frontend`.

## Limits

- It has never been used in a working clinic, and nobody outside the project has reviewed its security.
- New patients can only book sample doctors, so their visits stay "scheduled". The demos show a full visit.
- Every doctor has the same hours: 9:00 to 17:00 in 30-minute slots, every day.
- It doesn't send reminders.
- Patients can't cancel a visit from the website yet.
- The app doesn't record who viewed a patient's records.
- The double-booking results are from a simulation. There is no load test yet.
