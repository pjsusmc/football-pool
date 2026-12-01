# Football Pool (Flutter + Firebase, free Spark plan)

Weekly straight-up pick 'em. 1 point per correct pick. Picks lock at **1 hour before the
week's first game**. The last game of the week is the tiebreaker: players guess the
combined score, and if people tie on correct picks, the closest guess wins.

Firebase project ID: `football-pool-7a153`. No Cloud Functions, so no Blaze plan needed.

## How it works

- **App (Flutter):** sign in, create/join pools, make picks, view results. It also has:
  - **Standings:** season totals and a by-week tab; tap a name for that player's stats and
    pick-by-pick results.
  - **Everyone's picks:** a side-by-side grid for a week (grid icon on a week's picks screen).
    Available only after picks lock.
  - **Pick status:** the pool screen shows "X of Y have made picks" for the current week, reminds
    you if you haven't picked, and lets the commissioner see who hasn't (with their emails).
  - **Members:** the commissioner can remove a player (deletes their picks and results, not their
    login) from the people icon on the pool screen. The commissioner can also delete the pool.
  - **"Scores updated X minutes ago":** shows how fresh the synced scores are; turns orange if the
    sync has fallen behind.
- **Firestore rules:** enforce the pick lock server-side (`request.time < lockAt`) and keep other
  players' picks hidden until the week locks. Joining a pool is a rule-checked write: a user can
  only add their own uid to the member list.
- **Sync worker (`worker/`):** a small Node script run by GitHub Actions every ~15 minutes using a
  Firebase service account. It builds the season for new pools, locks weeks, pulls live scores from
  ESPN's public scoreboard, and scores each week (including the tiebreaker) when the last game ends.
  It also keeps a few helper records up to date: a "has submitted" marker per player and week (so
  the app can count picks without exposing them), each member's email (readable only by the
  commissioner), and a "last synced" time on the pool.

## One-time setup

### 1. Firebase (console: project football-pool-7a153)
- Authentication -> Sign-in method -> enable **Email/Password**
- Firestore Database -> Create database (production mode)

### 2. Deploy the rules (PowerShell, from this folder)
```powershell
flutter pub get
firebase deploy --only firestore
```

### 3. Service account key for the worker
1. Firebase console -> gear icon -> **Project settings** -> **Service accounts**
2. **Generate new private key** and save the JSON file **outside this project folder**.
   This key has full admin access to your project. Never commit it or share it.

### 4. GitHub
1. Create a new GitHub repository and push this project to it.
   - A **public** repo gets unlimited free Actions minutes (it's safe: the key is stored as a
     secret, not in the code).
   - A **private** repo gets 2,000 free minutes/month. A run every 15 minutes uses more than that,
     so change `7,22,37,52 * * * *` to `7 * * * *` (hourly) in `.github/workflows/sync.yml`, or keep it public.
2. Repo -> Settings -> Secrets and variables -> Actions -> **New repository secret**
   - Name: `FIREBASE_SERVICE_ACCOUNT`
   - Value: paste the **entire contents** of the JSON key file.
3. Repo -> **Actions** tab -> enable workflows if prompted -> open **Pool sync** -> **Run workflow**
   to trigger the first run by hand. It should finish green.
4. Delete the downloaded key file from your computer once the secret is saved (or store it somewhere
   safe).

### 5. Run the app
```powershell
flutter run
```
Sign up, create a pool, and wait for the next sync (use **Run workflow** to speed it up). The weeks
then appear in the pool.

## Playoffs

Playoff rounds (Wild Card, Divisional, Conference Championships, Super Bowl) are added to each pool
automatically as ESPN publishes the matchups, and use exactly the same rules as regular weeks: one
point per correct pick, lock 1 hour before the round's first game, and the round's
last game is the tiebreaker. They count toward the Season tab. The Pro Bowl is skipped.

## Things to know

- **Delays:** GitHub's scheduled runs are best-effort and can start many minutes, sometimes hours,
  late or be skipped, so scores and the "locked" label can lag. The schedule uses off-peak minutes
  (`7,22,37,52`) because `:00/:15/:30/:45` are the most congested. The pool screen shows when it
  last synced. If scores look stale, open **Actions -> Pool sync -> Run workflow** to refresh them
  by hand. The pick lock itself is exact: it's enforced by the rules against `lockAt`.
- **60-day rule:** GitHub pauses scheduled workflows in repos with no activity for 60 days. The
  season is shorter than that, but if syncing ever stops, re-enable it in the Actions tab.
- **Failures:** if a run fails, GitHub emails you. Logs are in the Actions tab.
- **ESPN endpoint:** unofficial. If it changes, only `worker/src/espn.ts` needs updating.
- **Ties:** a tied NFL game gives no point to either side. Players with no picks score 0.
- **Lock time:** one hour before the first game, set by `LOCK_LEAD_MS` in `worker/src/espn.ts`.
  Times are stored in UTC and shown in each player's own time zone.
- **Upgrading later:** if you ever move to Blaze, this worker can be swapped for scheduled Cloud
  Functions without changing the app much.

## Deploying changes

From this folder (PowerShell). If `firebase` isn't recognized, add `%AppData%\npm` to your PATH or
use `npx firebase-tools` in its place.

```powershell
flutter build web --release --pwa-strategy=none
firebase deploy --only hosting      # the website
firebase deploy --only firestore    # only when firestore.rules changed
```

`--pwa-strategy=none` turns off Flutter's caching service worker so a normal reload picks up new
deploys. Worker changes (`worker/`) take effect once they're pushed to GitHub.

## Importing picks made outside the app

`worker/data/historical-picks.txt` plus the **Import picks** workflow (`.github/workflows/import-picks.yml`)
import picks from a spreadsheet and re-score the weeks. Run it from **Actions -> Import picks ->
Run workflow**. Leave **Dry run** ticked first and read the log; untick it to write. Existing picks
are skipped unless **Overwrite** is ticked. It was a one-time tool and can be deleted when no longer needed.

## Data layout (Firestore)

- `pools/{poolId}`: name, season, commissionerUid, memberUids, lastSyncAt
- `pools/{poolId}/weeks/{weekId}`: status (open / locked / scored), lockAt, firstKickoffAt
  - `games/{gameId}`, `picks/{uid}`, `results/{uid}`, `submissions/{uid}`
- `pools/{poolId}/memberContacts/{uid}`: member email (commissioner-only read, worker-written)
- `users/{uid}`: displayName. A player showing as "Player" has no document or no `displayName` field.
