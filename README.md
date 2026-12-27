# Brain dump

A whiteboard for getting thoughts out of your head, then sorting them. It runs in any browser: https://ohcn4p.github.io/brain-dump/

- `index.html` is the whole app. The web version asks for a Google login and saves boards to that person's account. A downloaded copy, opened as a file, needs no login and keeps boards in the browser.
- `share.js` is the built online part: Google sign-in and live boards in Firestore.
- `sw.js` lets the web version open without internet.
- `cloud/` holds the source of `share.js`. After a change, run `npm install` and `npm run build` there.
- `firestore.rules` decides who can open a board: its owner and the people they invite. A private board is one with nobody invited. Publish it in the Firebase console under Firestore, Rules. Changing this file alone does nothing.
- `tests/rules.test.mjs` checks those rules against the Firestore emulator on port 8787. It needs the `firebase` and `@firebase/rules-unit-testing` packages.

The Firebase web key in the code is meant to be public. It names the project and gives no access by itself.
