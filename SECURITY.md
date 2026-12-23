# Security Policy

Thank you for helping keep Prestigious and its players safe.

## Reporting a vulnerability

**Please do not report security issues in public issues, pull requests or
Discord channels.**

Report them privately through GitHub instead:

1. Open the repository's **Security** tab.
2. Choose **Report a vulnerability**.
3. Fill in the form.

Only the maintainers can see the report.

Please include:

- what the problem is and what an attacker could do with it;
- the steps to reproduce it (requests, commands or screenshots);
- the affected part: the website, the API, the Discord bot or a desktop app;
- any ideas you have for fixing it.

## What counts

Anything that lets someone do what they should not be able to do, for example:

- accessing or changing another player's account, data or session;
- getting admin, developer or staff features without permission;
- creating, duplicating or stealing in-game currency, items or companions,
  for example through race conditions, double payouts or broken trades;
- bypassing cooldowns, rate limits or casino rules to gain an unfair advantage;
- injection, cross-site scripting, request forgery or open redirects;
- exposed secrets, tokens or personal data.

Game-balance opinions and ordinary bugs that give no unfair advantage are not
security issues. Please report those as normal issues.

## Out of scope

- Denial-of-service or load testing.
- Social engineering, phishing or spam aimed at players or staff.
- Vulnerabilities in Discord, GitHub, Cloudflare or other third-party
  services. Report those to the service itself.
- Reports from automated scanners with no demonstrated impact.

## Testing in good faith

If you test in good faith, follow these rules and report what you find, we will
not take action against you or your account:

- Use only your own accounts and data. Never access, change or delete other
  players' data.
- Do just enough to prove the problem. For example, duplicate an item once to
  show it can be done, rather than farming currency.
- Do not disrupt the live game or degrade it for other players.
- Give us a reasonable chance to fix the problem before you tell anyone
  else about it.

In-game gains obtained through a vulnerability may be removed once it is fixed.

## What to expect

- We aim to acknowledge your report within 7 days.
- We will keep you updated while we investigate and fix it.
- Once it is fixed, we are happy to credit you in the changelog if you would
  like.

Prestigious is a hobby project, so there is no bug bounty.

## Supported versions

Only the version currently running live, which is the latest `master` branch,
receives security fixes.
