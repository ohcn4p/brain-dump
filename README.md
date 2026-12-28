# Brain dump

A whiteboard for getting thoughts out of your head, then sorting them. It runs in any browser: https://ohcn4p.github.io/brain-dump/

- `index.html` is the whole app. The web version asks for a Google login and saves boards to that person's account. A downloaded copy, opened as a file, needs no login and keeps boards in the browser.
- `share.js` is the built online part: Google sign-in and live boards in Firestore.
- `sw.js` lets the web version open without internet, and shows reminders.
- `manifest.webmanifest` and `icons/` make it installable as an app on phones.
- `reminders/` is the service that sends reminders. It runs as a Cloudflare Worker, set up by `wrangler.jsonc`, and Cloudflare deploys it again after every push. It makes its own signing keys the first time it runs.
- `cloud/` holds the source of `share.js`. After a change, run `npm install` and `npm run build` there.
- `firestore.rules` decides who can open a board: its owner and the people they invite. A private board is one with nobody invited. Publish it in the Firebase console under Firestore, Rules. Changing this file alone does nothing.
- `tests/rules.test.mjs` checks those rules against the Firestore emulator on port 8787. It needs the `firebase` and `@firebase/rules-unit-testing` packages.

The Firebase web key in the code is meant to be public. It names the project and gives no access by itself.

`tests/reminders.test.mjs` checks the reminder service. It needs the `miniflare@4` package.

Signing in from the iPhone Home Screen app goes through Google and back to the page itself, so `https://ohcn4p.github.io/brain-dump/` has to be listed under Authorized redirect URIs of the project's web client.
