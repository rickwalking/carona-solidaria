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
| 9 | Google: sign out more than 5 minutes after signing in, then sign in again with the same account, twice in a row | Android, iOS | |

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

## Profile, privacy and deletion (CS-021)

**Not done.** No phone or emulator was available. Fill in the last column when a check has passed.

| #   | Check                                                                                                                                                                                                                                        | Platform     | Passed on (build, date) |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ----------------------- |
| 1   | "Baixar meus dados" opens the share sheet with `meus-dados-<date>.json`. Save it to the phone and send it by email: both times the file arrives complete and opens                                                                           | Android, iOS |                         |
| 2   | After sharing, after closing the sheet without choosing, and after killing the app while the other app is open and starting it again: the folder `account-export` in the app's cache is gone (`adb shell run-as`, or the container in Xcode) | Android, iOS |                         |
| 3   | Go back while the export is loading: no share sheet appears later                                                                                                                                                                            | Android, iOS |                         |
| 4   | Withdraw the church consent on a test account: two steps, then "Conta suspensa" with the reason                                                                                                                                              | Android, iOS |                         |
| 5   | Withdraw the location consent: "Eventos" says that a consent is missing; giving it again brings the events back                                                                                                                              | Android, iOS |                         |
| 6   | Delete a test account from the profile and from "Cadastro enviado": S-10 says "Sua conta foi excluída."; signing in again offers to restore it                                                                                               | Android, iOS |                         |
| 7   | "Editar dados": the keyboard never hides the field in use; a new phone shows in the profile at once                                                                                                                                          | Android, iOS |                         |
| 8   | TalkBack and VoiceOver: each consent is one stop with its date; "Retirar" names its consent; the consequence is read out when it appears; the logo is silent                                                                                 | Android, iOS |                         |
| 9   | The logo of the church in light and dark, at most 96 x 48, next to a long church name                                                                                                                                                        | Android, iOS |                         |
| 10  | Largest text of the phone (200%) on the four screens, also at the second step of both withdrawals                                                                                                                                            | Android, iOS |                         |
| 11  | On a suspended test account "Baixar meus dados" stands between the contact and "Sair" and opens the share sheet with the complete file; pressing "Sair" while it loads opens no share sheet, also with a slow connection                     | Android, iOS |                         |
| 12  | On a suspended test account "Excluir minha conta" stands after "Sair"; "Voltar" leads back; after deleting, S-10 says so, signing in again opens "Restaurar conta", and restoring leads to "Conta suspensa", not into the app                | Android, iOS |                         |

## Finding and booking a ride (CS-017)

**Not done.** No phone, emulator or Google Maps key was available. It needs a build with a Maps key.

| # | Check | Platform | Passed on (build, date) |
| --- | --- | --- | --- |
| 1 | Maps open on both platforms with our quiet style, in light and dark; Google's logo stays visible; no crash when a map opens and closes several times | Android, iOS | |
| 2 | First use of "Usar minha localização atual": our reason comes before the phone's question; "Continuar" shows that question once | Android, iOS | |
| 3 | Answer no, then no again: the map is offered, and later "Permitir localização nos Ajustes" opens the settings of this app | Android, iOS | |
| 4 | Share only an approximate position: the hint appears and the map can be corrected | Android, iOS | |
| 5 | Location switched off on the phone, or indoors without a signal: after 10 seconds at most the map is offered | Android, iOS | |
| 6 | The tip of the pin points at the place that is saved: put it on a street corner, save, and compare the region that is shown | Android, iOS | |
| 7 | The region drawn before saving is the same as the one on "Ver no mapa" afterwards | Android, iOS | |
| 8 | "Ver no mapa": circles, names below them and the figure of the event are sharp and complete, also after changing between light and dark; zoomed out, circles stay large enough to touch | Android, iOS | |
| 9 | Touch a circle, a name, and a place where two circles overlap: the right offer or the list of names appears | Android, iOS | |
| 10 | TalkBack and VoiceOver on the map: names are read with their distance, "Ver em lista" can be reached; the pin map can be left again | Android, iOS | |
| 11 | Ask for a seat with large text: the bar at the bottom scrolls to the last part and goes away there; the keyboard never hides the notes of a request | Android, iOS | |
| 12 | "Ligar" opens the phone with the number; "WhatsApp" opens the chat, and the browser without the app | Android, iOS | |
| 13 | With the contact on screen, leave the app for more than 5 minutes: at the return the number is loaded again, and without a connection it is not there | Android, iOS | |
| 14 | Look at the picture of the app in the list of recent apps while a contact is on screen, and decide whether that is acceptable | Android, iOS | |
| 15 | The back button or gesture closes a map that lies over a screen, and the form below still has its values | Android, iOS | |

## Notifications and links (CS-020)

**Not done.** No phone, Expo project or Firebase key was available. Needs a build with
`EAS_PROJECT_ID`, the Firebase files and `ADMIN_BASE_URL`, and the push keys in the Expo project.

| # | Check | Platform | Passed on (build, date) |
| --- | --- | --- | --- |
| 1 | After the first ride action the explanation appears, then the question of the system; a push arrives afterwards | Android 13+, iOS | |
| 2 | "Agora não": no question of the system, and no second explanation after the next ride action | Android, iOS | |
| 3 | A push with the app open: banner of the system; the list and both numbers follow | Android, iOS | |
| 4 | Tap a push with the app in the background, and with the app closed: its event opens once, "Voltar" leads to the events | Android, iOS | |
| 5 | The settings of the phone show the channels "Caronas" (high) and "Novidades" (normal), and pushes of each kind use the right one | Android | |
| 6 | Sign out: the notifications on the lock screen and the number on the icon (iOS) go away, and no push arrives any more. Also with flight mode on, and after a restart | Android, iOS | |
| 7 | Sign in with a second account on the same phone: only its pushes arrive | Android, iOS | |
| 8 | Delete the account: no push arrives any more | Android, iOS | |
| 9 | Turn notifications off in the settings: message on "Avisos", and both ways back on work | Android, iOS | |
| 10 | A link `<scheme>://event/<id>` from another app: signed out, waiting for approval, and signed in | Android, iOS | |
| 11 | A notice for coordinators opens the console in the browser, which asks for its own sign-in | Android, iOS | |
| 12 | Google sign-in still returns to the app (its address passes `+native-intent`) | iOS | |
| 13 | TalkBack and VoiceOver on "Avisos", "Notificações" and the explanation: "Não lido" comes first, the choices say whether they are on, the focus stays inside the explanation | Android, iOS | |
| 14 | Largest text (200%) on the three screens, light and dark | Android, iOS | |

## Offering and managing a ride (CS-018)

**Not done.** No phone or maps key was available. Needs two test members on two phones.

| # | Check | Platform | Passed on (build, date) |
| --- | --- | --- | --- |
| 1 | "Mudar" next to the time: the number keyboard opens, does not hide the fields, and the preview below follows | Android, iOS | |
| 2 | "Usar outro lugar": the map opens, the pin points at the place, and the preview then shows its region with "Sua região" | Android, iOS | |
| 3 | Accept a request on one phone: the pin on the small map stands where the passenger set theirs, with "Ponto de encontro" below it and Google's logo visible, in light and dark | Android, iOS | |
| 4 | The small map does not move under the finger, and the page scrolls over it | Android, iOS | |
| 5 | "Abrir no mapa" opens the maps app with the way to that point; without a maps app the browser opens | Android, iOS | |
| 6 | "Ligar" and "WhatsApp" reach the passenger | Android, iOS | |
| 7 | With a passenger's contact on screen, leave the app for more than 5 minutes: at the return it is loaded again, and without a connection neither number nor map is there | Android, iOS | |
| 8 | The passenger cancels while the driver looks at the page: after the next refresh the contact and the map are gone | Android, iOS | |
| 9 | The picture of the app in the list of recent apps while a meeting point is on screen: decide whether that is acceptable | Android, iOS | |
| 10 | TalkBack and VoiceOver on "Minha oferta": each action says whom it is about, the pin is read once | Android, iOS | |
| 11 | Largest text (200%) on the form, the requests and "Minha oferta", light and dark | Android, iOS | |

## Minhas caronas and the next ride (CS-019)

**Not done.** No phone was available. Needs two test members on two phones and a confirmed ride.

| # | Check | Platform | Passed on (build, date) |
| --- | --- | --- | --- |
| 1 | "Eventos": the pair (or the car, for a driver) runs to the edge next to "Sua próxima carona", and no word is broken, in light and dark | Android, iOS | |
| 2 | "Ligar" and "WhatsApp" in the header reach the driver | Android, iOS | |
| 3 | Leave the app for more than 5 minutes on "Eventos": both come back after loading; without a connection there is "Conecte-se para ver o contato" | Android, iOS | |
| 4 | The driver cancels on the other phone: after the push or a refresh the header has no contact any more | Android, iOS | |
| 5 | After the event the way back is still in the header and in "Próximas", and goes to "Anteriores" 2 hours later | Android, iOS | |
| 6 | Flight mode, close the app and open it again: "Próximas" shows the kept rides with the time, and an offer opens with "Conecte-se para ver esta oferta" | Android, iOS | |
| 7 | TalkBack and VoiceOver: each row is one sentence, the tab says "2 para responder" | Android, iOS | |
| 8 | Largest text (200%) on both tabs, light and dark | Android, iOS | |

## Reporting, blocking and no-shows (CS-022)

**Not done.** No phone was available. Needs two test members on two phones with a confirmed ride, and the
worker of the API running.

| # | Check | Platform | Passed on (build, date) |
| --- | --- | --- | --- |
| 1 | "Segurança" on the report: "Ligar para 190" opens the phone with the number in it and does not call by itself. Do not press call | Android, iOS | |
| 2 | The keyboard does not hide the text of the report, and the page scrolls to "Enviar denúncia" | Android, iOS | |
| 3 | Block from the page of a booking and from "Minha oferta": the list before appears without the person, with "Bloqueio feito." at the top for 6 seconds, and "Voltar" never leads to their name or contact | Android, iOS | |
| 4 | The phone of the blocked person: the ride is cancelled, and no notice, text or list says that there was a block | Android, iOS | |
| 5 | Unblock from "Perfil": both see each other's new rides again; the cancelled ride stays cancelled | Android, iOS | |
| 6 | After the departure, "Não compareceu" appears on both phones; after a mark by one, the other sees no difference | Android, iOS | |
| 7 | TalkBack and VoiceOver: the reasons read as radio options, the line about 190 is announced, each action on "Minha oferta" says whom it is about, "Bloqueio feito." is heard once after a block | Android, iOS | |
| 8 | Largest text (200%) on the three screens and on the menu of a passenger, light and dark | Android, iOS | |

## Repeating an offer and reminders (CS-012)

**Not done.** No phone was available. Needs two test members on two phones and two events to come.

| # | Check | Platform | Passed on (build, date) |
| --- | --- | --- | --- |
| 1 | "Anteriores": "Repetir esta oferta" under a past offer opens the page, and the new offer opens afterwards | Android, iOS | |
| 2 | "Repetir em outro evento" on "Minha oferta" does the same for an offer that is still on | Android, iOS | |
| 3 | The time on the page is the time of the new offer | Android, iOS | |
| 4 | 2 hours, 1 hour and 30 minutes before the departure both phones get a reminder that says so; tapping it opens the booking (passenger) and "Minha oferta" (driver); "Avisos" has one row for the ride | Android, iOS | |
| 5 | A ride at 7h: one reminder at 21h of the evening before, which says no time | Android, iOS | |
| 6 | The reminder on the lock screen has no name, place or address | Android, iOS | |
| 7 | TalkBack and VoiceOver on "Repetir oferta": each event is one choice with its position, and a time that does not fit is read out | Android, iOS | |
| 8 | Largest text (200%) on "Repetir oferta", light and dark | Android, iOS | |
