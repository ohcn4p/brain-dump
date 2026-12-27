# Brain dump

A whiteboard for getting thoughts out of your head, then sorting them. It runs in any browser.

- `index.html` is the whole app. Open it in a browser, no install needed. Boards are saved in that browser.
- `firestore.rules` decides who can open a shared board: its owner and the people they invite. Sharing itself isn't in the app yet.
- `tests/rules.test.mjs` checks those rules against the Firestore emulator on port 8787. It needs the `firebase` and `@firebase/rules-unit-testing` packages.
