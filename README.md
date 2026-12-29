# opalmer-backend

Create an admin account in the database configured by `MONGO_URI` in `.env`:

```sh
npm run create:admin
```

The command defaults to Admin Id `admin`, generates a random password, and prints
the credentials after creation. Store the password securely. Optional environment
variables `ADMIN_ID`, `ADMIN_NAME`, and `ADMIN_PASSWORD` override these defaults;
supplied passwords must contain at least 12 characters. Existing accounts are
never overwritten. Use these credentials in the dashboard login form.

## Guardian invitation "Open in AchieverPlus" link

Invitation emails include an **Open in AchieverPlus** button linking to
`<PUBLIC_API_URL>/link-child?sid=<Student ID>&code=<Invitation Code>`. That
public page (served at the app root, not under `/api/v1`) opens the app via
`achieverplus://link-child?sid=...&code=...`, which shows the parent's Link
Student form prefilled. Optional environment variable `PUBLIC_API_URL` sets the
public base URL of this API (default `https://api.classpulse.info`).
