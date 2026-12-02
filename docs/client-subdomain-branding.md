# Client Subdomain Branding

## What It Does

Each client can have a unique portal subdomain, for example `acme.frevone.frevo.co.in`. The client logo is shown on the login page and in the signed-in workspace in both Payroll UI and ESS/MSS. A request from that subdomain is scoped to that client by the API.

The subdomain does not grant access. Sign-in is allowed only for a user bound to that client, explicitly assigned to it, or an unrestricted administrator. Normal API permissions still apply.

## Configure Infrastructure

1. Point wildcard DNS `*.frevone.frevo.co.in` to the same frontend hosting target used by the portal. Keep the root/admin DNS record as it is.
2. Configure HTTPS for the wildcard hostname (`*.frevone.frevo.co.in`) at the edge/reverse proxy.
3. Deploy the API with `TenantDomains:RootDomain` set to `frevone.frevo.co.in`, without a leading dot.
4. Ensure the browser's API requests retain their normal `Origin` header and that the API's CORS policy allows the portal origin.

## Configure a Client

1. In **Settings → Clients**, edit the client and upload its logo.
2. Set a unique subdomain label, for example `acme`; do not enter the full URL.
3. Save. The full address is `https://acme.frevone.frevo.co.in`.
4. Give the user either a direct client assignment (`ClientId`), a selected-client assignment that includes this client, or unrestricted administrator access.
5. Open the address in a fresh browser tab and sign in with that user.

The subdomain is optional. Clients without one continue to use the existing central portal and organization branding. Blank subdomains are stored as `NULL`; a unique database index prevents duplicate names.

## Deployment Notes

The API's database initializer adds `clients.Subdomain` and its unique index without changing existing client rows. If startup auto-migration is disabled, run `Payroll.API/Database/Migrations/20261202_client_subdomains.sql` once before deploying the API. Deploy the API and both frontends together.

Existing product, public-site, ESS, API, and infrastructure hosts (`frevone`, `gad-hrms`, `gad-ess`, `api-frevone`, and `coolify`) plus reserved labels such as `www`, `api`, `admin`, `app`, `ess`, and `mss` are not treated as client workspaces.

## Workspace login guard

The shared API resolves the client from the browser Origin under `TenantDomains:RootDomain`; a direct client API hostname takes precedence. The reverse proxy must preserve browser Origin and the intended Host. Configure the same root domain on every API instance.

Before a session is created or an existing-session conflict/takeover is processed, login checks the resolved client against the authenticated user's direct ClientId or explicit selected-client assignments. A wrong-workspace attempt returns the generic unauthorized response and leaves existing sessions intact. Unrestricted administrators retain access to all client workspaces. Authenticated requests continue to be checked and scoped by TenantSubdomainScopeMiddleware.

This is additional workspace enforcement; Origin is browser context, not proof of identity. The API's user/client authorization remains required on the central portal and direct API requests. No new database columns are needed for this guard.

### Central login restriction

The HTTP login endpoint always enforces workspace login policy, including ESS requests and requests without Origin. A client-linked user must use an assigned client subdomain; a request without a resolved tenant is accepted only for an active administrator with no direct ClientId, no selected-client mode, and no client assignments. Administrator recognition uses the existing super_admin role or settings.manage/security.manage permissions. Administrators required to change their password can still sign in at the root to complete that step. Users assigned multiple clients may sign in at any explicitly assigned workspace. Root rejection occurs before session conflicts, takeover, or token issuance. Existing sessions are not revoked by this login-policy change. Configure a subdomain for each client before deployment.
