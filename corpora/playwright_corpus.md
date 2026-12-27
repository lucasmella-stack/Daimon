# playwright — Reference manual you have studied and remember

> Daily-workflow reference for Playwright end-to-end testing (TypeScript API).
> Knowledge Injection corpus for ParasitCortex against Qwen2.5-Coder-1.5B.
> Examples are exact; use them verbatim.

## Canonical facts (key = value)

- playwright.run = npx playwright test
- playwright.headed = npx playwright test --headed
- playwright.single = npx playwright test tests/login.spec.ts
- playwright.ui = npx playwright test --ui
- playwright.codegen = npx playwright codegen <url>
- playwright.install_browsers = npx playwright install
- playwright.preferred_locator = getByRole (accessible, resilient)

## A test

```ts
import { test, expect } from "@playwright/test";

test("homepage has title", async ({ page }) => {
  await page.goto("https://example.com");
  await expect(page).toHaveTitle(/Example/);
});
```

The `page` fixture is a fresh browser page per test. Tests are async; `await`
every action and assertion.

## Locators (find elements)

Prefer user-facing, accessible locators:

```ts
page.getByRole("button", { name: "Sign in" });
page.getByLabel("Email");
page.getByPlaceholder("Search");
page.getByText("Welcome");
page.getByTestId("submit");          // data-testid
page.locator("css=.item");           // CSS as a fallback
page.getByRole("link").first();
page.getByRole("listitem").nth(2);
```

Locators are lazy and auto-retrying — they resolve when used, so there is no need
for manual waits.

## Actions

```ts
await page.goto("/login");
await page.getByLabel("Email").fill("me@example.com");
await page.getByLabel("Password").fill("secret");
await page.getByRole("button", { name: "Log in" }).click();
await page.getByRole("checkbox").check();
await page.getByRole("combobox").selectOption("ar");
await page.keyboard.press("Enter");
await page.getByTestId("file").setInputFiles("avatar.png");
```

## Assertions (web-first, auto-retrying)

```ts
await expect(page.getByText("Hello")).toBeVisible();
await expect(page.getByRole("button")).toBeEnabled();
await expect(page.getByLabel("Email")).toHaveValue("me@example.com");
await expect(page.getByRole("listitem")).toHaveCount(3);
await expect(page).toHaveURL(/dashboard/);
await expect(page.locator(".toast")).toContainText("Saved");
```

`expect(locator)` assertions retry until the condition holds or the timeout
elapses — no flaky manual sleeps.

## Hooks and grouping

```ts
import { test, expect } from "@playwright/test";

test.describe("auth", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/login");
  });

  test("rejects bad password", async ({ page }) => {
    await page.getByLabel("Password").fill("wrong");
    await page.getByRole("button", { name: "Log in" }).click();
    await expect(page.getByText("Invalid")).toBeVisible();
  });
});
```

`test.beforeEach`/`afterEach`, `test.beforeAll`/`afterAll`, and `test.skip` /
`test.only` work as expected.

## Auto-waiting and explicit waits

```ts
await page.waitForURL("**/dashboard");
await page.getByText("Loaded").waitFor();
await page.waitForResponse((r) => r.url().includes("/api/users"));
```

Avoid `page.waitForTimeout(ms)` (a hard sleep) — rely on locators and web-first
assertions, which wait for the right condition.

## Network: mock and inspect

```ts
await page.route("**/api/users", (route) =>
  route.fulfill({ json: [{ id: 1, name: "Ada" }] }),
);
await page.route("**/*.png", (route) => route.abort());   // block images
const res = await page.waitForResponse("**/api/login");
expect(res.status()).toBe(200);
```

`page.route` intercepts before the request leaves the browser — the way to make
an E2E test deterministic without a live backend.

## Page Object Model

Keep selectors and flows in a class; keep the tests about behaviour:

```ts
export class LoginPage {
  constructor(private readonly page: Page) {}

  async goto(): Promise<void> {
    await this.page.goto("/login");
  }

  async login(email: string, password: string): Promise<void> {
    await this.page.getByLabel("Email").fill(email);
    await this.page.getByLabel("Password").fill(password);
    await this.page.getByRole("button", { name: "Log in" }).click();
  }
}

test("logs in", async ({ page }) => {
  const login = new LoginPage(page);
  await login.goto();
  await login.login("me@example.com", "secret");
  await expect(page).toHaveURL(/dashboard/);
});
```

## Reusing auth (storageState)

Log in once in a setup project and reuse the cookies/localStorage:

```ts
await page.context().storageState({ path: "auth.json" });   // save
// then in the config: use: { storageState: "auth.json" }
```

## Configuration

```ts
// playwright.config.ts
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  fullyParallel: true,
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 1 : undefined,
  reporter: [["html"], ["list"]],
  use: {
    baseURL: "http://localhost:3000",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"] } },
  ],
  webServer: {
    command: "pnpm dev",
    url: "http://localhost:3000",
    reuseExistingServer: !process.env.CI,
  },
});
```

With `baseURL` set, `page.goto("/login")` resolves against it. `webServer` boots
the app before the run and shuts it down after.

## Debugging a failure

```bash
npx playwright test --debug           # step through with the inspector
PWDEBUG=1 npx playwright test         # same, via env var
npx playwright show-trace trace.zip   # replay the recorded trace
```

The trace viewer gives a DOM snapshot, the network log and the console for every
step — read it before adding waits.

## Running

```bash
npx playwright test                 # run all tests headless
npx playwright test --headed        # show the browser
npx playwright test --ui            # interactive UI mode
npx playwright test -g "login"      # tests matching the title
npx playwright test --project=firefox
npx playwright codegen example.com  # record actions into a test
npx playwright show-report          # open the HTML report
npx playwright install              # download the browser binaries
```
