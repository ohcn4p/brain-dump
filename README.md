# Brain dump

A whiteboard for getting thoughts out of your head, then sorting them. It runs in any browser: https://ohcn4p.github.io/brain-dump/

- `index.html` is the whole app. Private boards are saved in the browser and need no account. A downloaded copy works as a file too, without sharing.
- `share.js` is the built online part: Google sign-in and live shared boards in Firestore. The app loads it only when someone uses sharing.
- `cloud/` holds its source. After a change, run `npm install` and `npm run build` there.
- `firestore.rules` decides who can open a shared board: its owner and the people they invite. Publish it in the Firebase console under Firestore, Rules. Changing this file alone does nothing.
- `tests/rules.test.mjs` checks those rules against the Firestore emulator on port 8787. It needs the `firebase` and `@firebase/rules-unit-testing` packages.

The Firebase web key in the code is meant to be public. It names the project and gives no access by itself.
