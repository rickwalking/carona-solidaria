# Smoke checklist

What has to be tried by hand on a real build, because no automated test can prove it. Stories add
their checks; CS-023 completes the list and records the run on a preview build.

## Sign-in (CS-015)

| # | Check | Platform | Passed on (build, date) |
| --- | --- | --- | --- |
| 1 | **Google sign-in on an iPhone reaches onboarding.** This proves that the patched module compiles and that Google signs our nonce into the token (ADR 0004). The API refuses the token otherwise (401). | iOS | |
| 2 | Google: choose an account, cancel (no error), sign in a second time with another account | Android, iOS | |
| 3 | Google without Play Services, or with an old version: a clear message, no crash | Android | |
| 4 | Apple: the first sign-in brings the name, a later one works without it; cancel; private email | iOS | |
| 5 | Both buttons in light and dark: same size, label in Portuguese, read by the screen reader | Android, iOS | |
| 6 | "Sobre você": the keyboard never hides the field in use; name and phone can be autofilled | Android, iOS | |
| 7 | Terms and privacy pages open; the contact link works with and without the app it needs | Android, iOS | |
| 8 | An approval while the app is in the background shows the events when it returns | Android, iOS | |

## Events (CS-016)

**Not done.** No phone or emulator was available. Fill in the last column when a check has passed.

| # | Check | Platform | Passed on (build, date) |
| --- | --- | --- | --- |
| 1 | TalkBack and VoiceOver on "Eventos": each event is one stop, read as title, weekday and date, time, place and my part in it; the figures are silent; the week titles are headings | Android, iOS | |
| 2 | TalkBack and VoiceOver on an event: the date and hours are one sentence; my status names "Ida" and "Volta"; "Como chegar" is a link; "Voltar" comes first | Android, iOS | |
| 3 | With a slow connection "Carregando eventos" is announced once; a load error is announced and "Tentar de novo" can be reached | Android, iOS | |
| 4 | Largest text of the phone (200%): nothing is cut on either screen, also with a long title and place, and on a small phone | Android, iOS | |
| 5 | "Como chegar" opens Google Maps (Android) or Apple Maps (iOS) with the right place as the destination; on Android without Google Maps the browser opens | Android, iOS | |
| 6 | Open the list, close the app, turn on flight mode, start it again: the list and an event never opened before show with "Sem conexão. Mostrando informações de ...". No "Como chegar", but the reason | Android, iOS | |
| 7 | Turn flight mode off on that event: the message goes away and "Como chegar" appears without leaving the screen | Android, iOS | |
| 8 | Pull to refresh on both screens: the system's sign shows and goes away | Android, iOS | |
| 9 | The figure of the event runs off the right edge and never covers the title; light and dark; compare with S-30 and S-31 | Android, iOS | |
| 10 | The events stand under the right week title and day, compared with a calendar (each phone has its own date data) | Android, iOS | |
| 11 | Go back with the gesture or button of the system, from an event opened in the list and from one opened by a link | Android, iOS | |
