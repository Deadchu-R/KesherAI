# Mobile automation spec (guards)

Source: research r-20261220-25 (Mika Android agent). Code: `packages/core/src/mobile-automation.ts`.

Before every autonomous phone step, `guardMobileStep(screen, stepsDone, config)` decides run or halt:

1. **App denylist** (`appDenylist`): package names, or prefixes ending in `.*`. A built-in list (banks, wallets,
   password managers, phone Settings, Play Store) cannot be removed; the owner's entries are added on top.
2. **Step cap** (`maxSteps`, default 25, clamped 1..500): at the cap the run halts and asks "Continue for N more?".
3. **Hand-off detector**: a sign-in screen (password field, "Sign in", "Verification code", Hebrew equivalents) or a
   payment screen (card number, CVV, checkout, Hebrew equivalents) halts the run. Nothing is tapped or typed; a
   foreground approval prompt asks the user to take over and press Continue.

Order: denylist, then hand-off, then step cap. The check is pure and covered by `mobile-automation.test.ts`
(simulated login and payment screens). Not yet wired to a phone transport; settings UI is open.
