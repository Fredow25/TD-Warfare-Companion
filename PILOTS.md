# TD WARFARE Companion: what it does on your PC

The companion is a small Windows app. During a battle report it shares your EVE combat log,
so the report shows what really happened: damage, reps, neuts, tackle and ammo.

It is made by TD Warfare. It is **not made, approved or endorsed by CCP Games**. CCP doesn't
approve third-party software; it tolerates tools like this one at its discretion, so you use it
at your own risk. The companion only reads log files EVE writes to disk: it never changes,
reads the memory of, draws over or sends input to the EVE client.

## What it reads

- **EVE's Gamelogs folder** only, normally `Documents\EVE\logs\Gamelogs`. It opens these
  files read-only, the same way Notepad would, and never locks or changes them.
- From those files it looks at three kinds of lines: combat lines, ammo reload lines, and
  the lines that say which solar system you jumped or undocked into.

## What it sends

Only when **all** of these are true:

1. your fleet has opened a TD Warfare battle report;
2. you signed in with that character and its switch is on;
3. sharing isn't paused;
4. the character is in one of the report's systems. Your log says so when you jump or
   undock. If it hasn't yet (you logged in in space), the app uses the system EVE reports
   for you (see "Your location" below). If neither knows, it asks you first and sends
   nothing until you answer.

Then it sends **combat lines and reload lines**, exactly as EVE wrote them, from the start of
the report until it closes. That includes the names, corporations and ships of the pilots you
fought, as your log shows them. "What's being sent" in the app lists every line as it leaves.

Logs are easy to edit, so TD Warfare treats what you send as your own account of the fight
and checks it against killmails.

## What it never touches

- **Chat logs.** The Chatlogs folder is never opened.
- **Where you are, from your log.** System lines are read on your PC to decide whether to
  share, and are never sent.
- **Anything else in your logs**: other notifications, mining, market or bounty lines.
- **The EVE client.** No overlay, no screen reading, nothing that reads, changes or sends
  input to EVE.
- **Your EVE password and EVE tokens.** You sign in through EVE's own website in your
  browser; the app only gets a TD Warfare device key, kept in Windows Credential Manager.
- **No tracking.** The app sends no usage statistics. Besides sharing, it only asks
  GitHub whether a new version exists.

## Your location, from EVE

When you sign in, EVE asks whether TD Warfare may read your character's **current location**
(scope `esi-location.read_location.v1`). You can untick it there; the app then asks you
"Is this character in the fight?" instead.

If you allow it:

- TD Warfare's **server** keeps one EVE token for that character, encrypted. It never
  reaches the app, and it is deleted when you sign out of the app on that PC.
- **Only while a battle report is live**, and only while your companion is running, the
  server asks EVE about every 30 seconds which system your character is in.
- That system goes back **only to your own app**, which uses it for lines your log hasn't
  placed yet. The server keeps it in memory for a few minutes and never stores it.
- To withdraw it: sign in again with that character and untick location at EVE, sign out
  of the app, or revoke "TD Warfare" on EVE's third-party applications page
  (https://developers.eveonline.com/authorized-apps).

## Pausing

- **Pause sharing** in the app, or in the tray menu (right-click the icon near the clock).
- Each character has its own switch under "Characters on this PC".

Lines written while paused or switched off are **never** sent, not even later or after a
restart.

Closing the window keeps the companion in the tray. To stop it completely, choose **Quit**
in the tray menu.

## Who sees what you share, and how long it's kept

- **Members of the alliance** see your shared numbers and lines in the battle report, and on
  your pilot page in TD Warfare.
- **The alliance's own tools** (for example TD Logistics or TD Industry) can read them through
  TD Warfare's export, using a key an admin creates. They're never published openly.
- TD Warfare keeps your shared lines with the battle report. Signing out stops sharing but
  doesn't remove lines you already sent: to have them deleted, ask a TD Warfare admin.

## What stays on your PC

- `%APPDATA%\org.tileandominium.warfare.companion\`: lines waiting to be sent (deleted
  once the server has them, dropped after 24 hours), your pause history and settings.
- `%LOCALAPPDATA%\org.tileandominium.warfare.companion\`: the window's browser cache.
- Windows Credential Manager, an entry whose name contains "TD Warfare Companion": the device key.

## Uninstalling

1. In the app, open **Settings → Sign out**. This removes the device from your account.
2. Turn off **Open when Windows starts** in Settings (or in Task Manager → Startup apps).
3. Windows **Settings → Apps → Installed apps → TD WARFARE Companion → Uninstall**.
4. To remove everything, delete the folders `%APPDATA%\org.tileandominium.warfare.companion`
   and `%LOCALAPPDATA%\org.tileandominium.warfare.companion`, and in Credential Manager →
   Windows Credentials, the entry whose name contains "TD Warfare Companion".

## First install

The installer isn't code-signed yet, so Windows may say "Windows protected your PC". Click
**More info → Run anyway**. Updates are signed: the app refuses any update that wasn't
signed by TD Warfare.

---

This material is used with limited permission of CCP Games. No official affiliation or endorsement
by CCP Games is stated or implied.

© 2014 CCP hf. All rights reserved. "EVE", "EVE Online", "CCP", and all related logos and images are
trademarks or registered trademarks of CCP hf.
