// Every string the interface shows (tray menu included). To add a language, copy `en`,
// translate the values, and add it to `languages`. Functions take values that are always
// rendered as text, never as HTML.

const en = {
  appName: 'TD WARFARE Companion',
  titleBar: { minimize: 'Minimize to tray', close: 'Close to tray', settings: 'Settings' },

  setup: {
    title: 'Set up the companion',
    stepOf: (n: number, total: number) => `Step ${n} of ${total}`,
    back: 'Back',
    next: 'Continue',
    finish: 'Start watching',
    signIn: {
      heading: 'Sign in with EVE',
      body: 'Sign in through EVE Online in your browser. Your EVE password and EVE tokens never reach this app.',
      location: 'EVE also asks to let TD Warfare read your character’s current location. While a battle report is live, the server uses it to tell the app which system you’re in when your log hasn’t said yet. You can untick it at EVE: the app then asks you instead.',
      button: 'Sign in with EVE',
      waiting: 'Waiting for your browser…',
      linked: 'Linked characters',
      addMore: 'Add characters',
      addMoreHint: 'EVE signs in one character at a time. Sign in again with another character to add it; the others stay linked.',
      none: 'No characters linked yet.',
      skip: 'Skip for now',
    },
    folder: {
      heading: 'Check the log folder',
      body: 'The companion reads EVE’s Gamelogs folder. It never opens Chatlogs.',
      found: 'Found',
      notFound: 'Not found',
      change: 'Change',
      pickTitle: 'Choose your EVE Gamelogs folder',
      hint: 'In EVE, combat logs are saved under Documents\\EVE\\logs\\Gamelogs.',
    },
    share: {
      heading: 'Choose when to share',
      auto: 'Only during a battle report',
      autoHint: 'Sharing starts when your fleet opens a battle report and stops when it closes.',
      ask: 'Ask me each time',
      askHint: 'When a battle report opens, the companion asks before sending anything.',
      autostart: 'Open when Windows starts',
      autostartHint: 'Starts quietly in the tray.',
    },
  },

  band: {
    fight: 'Fight in progress',
    watching: 'Watching for a fight',
    paused: 'Sharing paused',
    signedOut: 'Not signed in',
    offline: 'Offline',
    folderMissing: 'Log folder not found',
    askReport: 'A battle report is open',
    fightLine: (title: string, systems: string) => `Sharing to “${title}” · ${systems}`,
    fightNobody: (systems: string) => `None of your characters is in ${systems}. Nothing is being sent.`,
    watchingLine: 'Sharing starts by itself when your fleet opens a battle report.',
    watchingAskLine: 'When your fleet opens a battle report, you’ll be asked before anything is sent.',
    pausedLine: 'Lines written while paused are never sent, not even later.',
    signedOutLine: 'Sign in with EVE to share your combat logs with battle reports.',
    offlineLine: (n: number) => n === 0 ? 'Trying to reconnect.' : `${n.toLocaleString('en-US')} ${n === 1 ? 'line' : 'lines'} waiting. They’ll be sent when the connection is back.`,
    folderMissingLine: 'The companion can’t find EVE’s Gamelogs folder. Choose it to start watching.',
    askLine: (title: string) => `Share your combat logs to “${title}”?`,
    share: 'Share',
    dontShare: 'Not this one',
    openReport: 'Open battle report',
    pause: 'Pause sharing',
    resume: 'Resume sharing',
    signIn: 'Sign in with EVE',
    chooseFolder: 'Choose folder',
    question: (name: string, title: string) => `Is ${name} in the fight “${title}”?`,
    questionHint: 'The companion doesn’t know this character’s system yet. Nothing is sent until you answer.',
    questionHintNoLocation: 'The companion doesn’t know this character’s system yet. Nothing is sent until you answer. Sign in again with this character and allow location at EVE, and the app won’t need to ask.',
    yes: 'Yes, share',
    no: 'No',
  },

  notices: {
    formatUnknown: 'Some combat lines weren’t recognized. Is EVE set to English? They’re still sent and the server reads them, but the numbers here may be incomplete.',
    namesMissing: 'Pilot names are missing from your combat log. In EVE, check your overview settings so combat messages show the pilot’s name.',
    noLogs: 'No game logs yet. Start EVE and log in a character.',
    trayTitle: 'Still running in the tray',
    trayBody: 'Closing the window keeps the companion running, so it can share during battle reports. Open it again or quit from the tray icon near the clock.',
    trayOk: 'Got it',
    quit: 'Quit instead',
    error: (msg: string) => msg,
    dismiss: 'Dismiss',
  },

  characters: {
    heading: 'Characters on this PC',
    footnote: 'Only combat and reload lines leave this PC. Chat logs are never opened.',
    unknown: (id: number) => `Character ${id}`,
    switchLabel: (name: string) => `Share ${name}`,
    fromEve: 'from EVE',
    locationOff: 'Location off · sign in again to allow it',
    playing: 'Playing now',
    state: {
      not_linked: 'Not linked · sign in with this character to share',
      off: 'Sharing off',
      idle: 'Ready',
      sharing: 'Sharing',
      other_system: 'In another system · not shared',
      waiting: 'Waiting for your answer',
    } as Record<string, string>,
  },

  stats: {
    dealt: 'Damage dealt',
    taken: 'Damage taken',
    reps: 'Remote reps',
    cap: 'Cap transfers',
    given: 'Given',
    received: 'Received',
    neut: 'Cap neuted',
    lastFight: (title: string) => `Last fight: ${title}`,
    thisFight: (title: string) => title,
    none: 'No fight yet',
    chartTitle: 'Last 5 minutes',
    chartLabel: (dealt: number, taken: number) => `Damage over the last five minutes: ${dealt.toLocaleString('en-US')} dealt, ${taken.toLocaleString('en-US')} taken.`,
    chartTable: 'Show as table',
    chartHide: 'Hide table',
    time: 'Time',
    ago: (s: number) => s === 0 ? 'now' : `−${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`,
  },

  feed: {
    heading: 'What’s being sent',
    empty: 'Nothing sent yet. Lines show here the moment they leave this PC.',
    ammoUnknown: 'Ammo unknown',
    you: 'you',
    kind: {
      damage_dealt: 'hit', damage_taken: 'hit by', miss_dealt: 'missed', miss_taken: 'missed by',
      repair_given: 'repaired', repair_received: 'repaired by', cap_transfer_given: 'cap to', cap_transfer_received: 'cap from',
      neut_dealt: 'neuted', neut_taken: 'neuted by', nos_dealt: 'drained', nos_taken: 'drained by',
      tackle_dealt: 'tackled', tackle_taken: 'tackled by', tackle_seen: 'tackle', reload: 'reload', location: 'moved', unknown: 'line',
    } as Record<string, string>,
    reload: (charge: string, group: string) => `${charge} → ${group}`,
    unrecognized: 'Unrecognized line (sent as is)',
  },

  footer: {
    connectivity: { signed_out: 'Signed out', connecting: 'Connecting…', online: 'Connected', offline: 'Offline' } as Record<string, string>,
    queued: (n: number) => `${n.toLocaleString('en-US')} waiting`,
    sent: (n: number) => `${n.toLocaleString('en-US')} sent`,
    eveTime: 'Times shown in EVE time',
    update: (v: string) => `Version ${v} is available`,
    install: 'Install and restart',
    installing: 'Installing…',
  },

  settings: {
    title: 'Settings',
    account: 'Account',
    signOut: 'Sign out',
    signOutHint: 'Signing out removes this device from your account. Nothing more is sent.',
    close: 'Done',
    version: (v: string) => `Version ${v}`,
  },

  // Required by CCP: the Developer License Agreement's proprietary notice (section 7.1) and the
  // Content Creation Terms' disclaimer, word for word. Don't reword these two.
  legal: {
    heading: 'About',
    risk: 'CCP doesn’t approve third-party software. It tolerates tools like this one at its discretion, and you use it at your own risk.',
    whoSees: 'What you share goes to TD Warfare. Members of the alliance see it in the battle report, and the alliance’s own tools can read it through TD Warfare’s export.',
    stored: 'TD Warfare keeps your shared lines with the battle report. Signing out stops sharing; to have lines you already shared deleted, ask a TD Warfare admin.',
    disclaimer: 'This material is used with limited permission of CCP Games. No official affiliation or endorsement by CCP Games is stated or implied.',
    notice: '© 2014 CCP hf. All rights reserved. "EVE", "EVE Online", "CCP", and all related logos and images are trademarks or registered trademarks of CCP hf.',
  },

  tray: {
    stats: (dealt: string, taken: string) => `Dealt ${dealt} · Taken ${taken}`,
    open: 'Open companion',
    quit: 'Quit',
  },
};

export type Strings = typeof en;
export const languages: Record<string, Strings> = { en };
export const t: Strings = en;
