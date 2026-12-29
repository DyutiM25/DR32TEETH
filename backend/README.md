# DR32TEETH API

The Node.js and Express API behind [DR32TEETH](../README.md). It uses PostgreSQL through Prisma, and Redis for login codes and their limits.

The [main README](../README.md) covers [setup](../README.md#run-it-on-your-computer), [tests](../README.md#tests) and [who can open patient records](../README.md#who-can-open-patient-records).

## Where things are

| Folder | What's in it |
|---|---|
| `routes/` | API addresses, and who may call each one |
| `middleware/` | Login, role and patient record checks |
| `controllers/` | What each request does |
| `prisma/` | Database tables and migrations |
| `utils/` | Emails, PDFs, login codes, time slots and demo data |
| `scripts/` | Double-booking simulation and demo data reset |
| `test/` | Tests that call the real server |

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Starts the API and restarts it when code changes |
| `npm start` | Starts the API |
| `npm test` | Runs the tests. Needs a test database |
| `npm run race` | Runs the double-booking simulation. Needs a test database |
| `npm run seed:demo` | Resets the demo data in the database set in `.env` |

Settings are listed in [.env.example](.env.example).
