'use strict';
// Starting content, taken from the UPSTREAM Master Liturgical Coordination Plan (working draft).
// Everything here can be edited in the admin screens after the first run.

const LOCATION = 'Spilman Auditorium, Ridgecrest Conference Center, 1 Ridgecrest Drive, Black Mountain, NC 28711';
const OLD_LOCATION = 'Ridgecrest Conference Center, NC (room TBD)';

// Each role (slot) belongs to a sign-up option ("signup_as"). Volunteers choose sign-up options;
// coordinators assign them to any role in that option. pool: 'general' (common form), 'lector'
// (lector form) or 'external' (handled by another team: not offered on sign-up, not assigned here).
const R = 'Roman Rite', Q = 'Holy Qurbana';
const ALTAR_R = `Altar server – ${R}`, ALTAR_Q = `Altar server – ${Q}`;
const romanMinistries = (bishop) => [
  { role: 'Master of Ceremonies', pool: 'external', handled_by: 'Clergy & episcopal ceremonies team', needed: 1 },
  { role: 'Lector', signup_as: `Lector – ${R}`, pool: 'lector', description: 'Proclaims the First Reading (and Second Reading when prescribed) and the Universal Prayer.', needed: 2 },
  { role: 'Psalmist / Cantor', pool: 'external', handled_by: 'Music ministry', needed: 1 },
  { role: 'Altar server', signup_as: ALTAR_R, description: 'Cross, candles, book.', needed: 4 },
  { role: 'Thurifer', signup_as: ALTAR_R, description: 'Only if incense is used. Experienced servers only.', needed: 1 },
  ...(bishop ? [
    { role: 'Mitre bearer', signup_as: ALTAR_R, description: 'Bishop-presided Mass. Experienced servers only.', needed: 1 },
    { role: 'Crosier bearer', signup_as: ALTAR_R, description: 'Bishop-presided Mass. Experienced servers only.', needed: 1 },
  ] : []),
  { role: 'Sacristan', description: 'Prepares vessels, linens, books and vestments; cleans up after Mass.', needed: 2 },
  { role: 'Extraordinary Minister of Holy Communion', description: 'Only as needed and authorized; must be commissioned in your parish.', needed: 6 },
  { role: 'Gift bearer', description: 'Brings up the bread and wine at the Preparation of the Gifts.', needed: 2 },
  { role: 'Usher / hospitality', pool: 'external', handled_by: 'General volunteers pool', needed: 6 },
  { role: 'Choir / musician', pool: 'external', handled_by: 'Music ministry', needed: 8 },
  { role: 'Creativity & decor', pool: 'external', handled_by: 'Creativity / Decor team', needed: 3 },
  { role: 'Sound / AV', pool: 'external', handled_by: 'On-site logistics & AV team', needed: 1 },
];

// Eucharistic Adoration & Benediction is its own celebration (rite 'Adoration'), not part of a Mass.
const adoration = [
  { role: 'Adoration prayer team', pool: 'external', handled_by: 'Adoration & Confessions team', needed: 4 },
  { role: 'Adoration music', pool: 'external', handled_by: 'Music ministry', needed: 3 },
  { role: 'Altar server (Benediction)', signup_as: ALTAR_R, description: 'Candles and thurible for exposition and Benediction.', needed: 2 },
  { role: 'Sacristan', description: 'Prepares the monstrance, humeral veil, candles and incense.', needed: 1 },
];
const adorationEvent = (date, slug, extra = {}) => ({
  slug, title: 'Eucharistic Adoration & Benediction', subtitle: null, event_date: date, start_time: 'TBD', location: LOCATION,
  rite: 'Adoration', liturgical_day: null, color: 'White', celebrant: null, homilist: null, readings: null, slots: adoration, ...extra,
});

const qurbana = [
  { role: 'Master of Ceremonies (Qurbana)', pool: 'external', handled_by: 'Clergy & episcopal ceremonies team', needed: 1 },
  { role: 'Lector (Qurbana)', signup_as: `Lector – ${Q}`, pool: 'lector', description: 'Proclaims the readings. Familiarity with the Syro-Malabar order preferred.', needed: 2 },
  { role: 'Altar server (Qurbana)', signup_as: ALTAR_Q, description: 'Experience serving the Holy Qurbana required.', needed: 4 },
  { role: 'Thurifer (Qurbana)', signup_as: ALTAR_Q, description: 'Experienced Qurbana servers only.', needed: 1 },
  { role: 'Sacristan', description: 'Prepares the sanctuary, vessels and vestments with the Syro-Malabar clergy.', needed: 2 },
  { role: 'Choir / musician', pool: 'external', handled_by: 'Music ministry', needed: 8 },
  { role: 'Usher / hospitality', pool: 'external', handled_by: 'General volunteers pool', needed: 6 },
  { role: 'Creativity & decor', pool: 'external', handled_by: 'Creativity / Decor team', needed: 3 },
  { role: 'Sound / AV', pool: 'external', handled_by: 'On-site logistics & AV team', needed: 1 },
];

// Descriptions shown on the sign-up forms for options that cover several roles.
const groupDescriptions = {
  [ALTAR_R]: 'Serves at the Roman Rite Masses as altar server, thurifer, mitre or crosier bearer. Experience serving at Mass required.',
  [ALTAR_Q]: 'Serves at the Syro-Malabar Holy Qurbana, including as thurifer. Experience serving the Qurbana required.',
  [`Master of Ceremonies – ${R}`]: 'Coordinates ministers and the sanctuary at the Roman Rite Masses. Experienced MCs only.',
  [`Master of Ceremonies – ${Q}`]: 'Coordinates ministers and the sanctuary at the Holy Qurbana. Experienced MCs only.',
  [`Lector – ${R}`]: 'Proclaims the readings and the Universal Prayer at the Roman Rite Masses.',
  [`Lector – ${Q}`]: 'Proclaims the readings at the Syro-Malabar Holy Qurbana.',
};

// Clergy named in the Master Liturgical Coordination Plan (working draft). Alternatives such as
// "Bishop Dumas or Bishop Alex" are listed but not assigned; coordinators confirm everything.
const clergy = [
  { key: 'fernandes', title: 'Bishop', name: 'Earl Fernandes', rank: 'bishop', rite: 'Roman' },
  { key: 'dumas', title: 'Bishop', name: 'Dumas', rank: 'bishop', rite: 'Roman', notes: 'Possible celebrant Dec 29 / Jan 1 (if available).' },
  { key: 'alex', title: 'Bishop', name: 'Alex', rank: 'bishop', notes: 'Possible celebrant Dec 29 / Jan 1 (if available).' },
  { key: 'bitaju', title: 'Fr.', name: 'Bitaju', rank: 'priest', notes: 'Possible celebrant Dec 29.' },
  { key: 'pulickal', title: 'Fr.', name: 'Thomas Pulickal', rank: 'priest' },
  { key: 'jacob', title: 'Fr.', name: 'Mathew Jacob', rank: 'priest', rite: 'Syro-Malabar' },
  { key: 'delacy', title: 'Fr.', name: 'Stephen DeLacy', rank: 'priest', diocese: 'ADOP' },
  { key: 'lobo', title: 'Fr.', name: 'Simon Lobo', rank: 'priest' },
  { key: 'terrance', title: 'Fr.', name: 'Terrance', rank: 'priest' },
  { key: 'rajeev', title: 'Fr.', name: 'Rajeev', rank: 'priest', notes: 'Possible exposition Dec 31 (or Fr. Kevin).' },
  { key: 'kevin', title: 'Fr.', name: 'Kevin', rank: 'priest', notes: 'Possible exposition Dec 31 (or Fr. Rajeev).' },
  { key: 'dony', title: 'Deacon', name: 'Dony', rank: 'deacon', notes: 'Overall liturgical coordinator.' },
];
const clergyAssignments = [
  { event: 'dec-29-opening-mass', clergy: 'pulickal', role: 'Homilist' },
  { event: 'dec-30-mass', clergy: 'fernandes', role: 'Principal celebrant' },
  { event: 'dec-30-mass', clergy: 'fernandes', role: 'Homilist' },
  { event: 'dec-30-adoration', clergy: 'dony', role: 'Adoration lead' },
  { event: 'dec-30-adoration', clergy: 'lobo', role: 'Adoration lead' },
  { event: 'dec-30-adoration', clergy: 'terrance', role: 'Exposition / Benediction' },
  { event: 'dec-31-holy-qurbana', clergy: 'jacob', role: 'Principal celebrant' },
  { event: 'dec-31-holy-qurbana', clergy: 'delacy', role: 'Homilist' },
];

module.exports = {
  adorationSlots: adoration,
  LOCATION,
  OLD_LOCATION,
  clergy,
  clergyAssignments,
  groupDescriptions,
  formularyProposals: [
    { slug: 'dec-29-opening-mass', formulary: 'In Thanksgiving to God (For Giving Thanks to God)', status: "Needs bishop's permission",
      note: 'Thanksgiving for 25 years of Jesus Youth. Readings to be chosen from Lectionary 943–947; the proper readings of the day are listed until then.' },
    { slug: 'dec-30-mass', formulary: 'For Promoting Harmony (To Foster Harmony)', status: "Needs bishop's permission",
      note: 'Readings to be chosen from Lectionary 953–956; the proper readings of the day are listed until then.' },
  ],
  settings: {
    site_title: 'UPSTREAM Liturgy',
    site_tagline: 'Jesus Youth USA 25th Jubilee Conference · December 29, 2026 – January 2, 2027 · Ridgecrest Conference Center, NC',
    home_intro: 'Welcome! This is the home for all the Masses, the Holy Qurbana, Adoration and Confessions at UPSTREAM. Browse each celebration below, then sign up to serve. Every assignment is confirmed individually by the liturgy team, and you will receive an orientation before you arrive.',
    resources: 'Overall liturgical coordinator: Deacon Dony\n\nWhat to expect after you sign up:\n- A coordinator reviews your sign-up and confirms your role.\n- You will be invited to an online orientation in December.\n- Please arrive at your rehearsal on time and in appropriate attire.\n\nExtraordinary Ministers of Holy Communion serve only as needed and must already be commissioned in their home parish.\n\nAll assignments remain subject to confirmation and applicable liturgical norms.',
    contact_email: '',
  },
  events: [
    {
      slug: 'dec-29-opening-mass',
      title: 'Opening Mass',
      subtitle: 'Thanksgiving for 25 years of Jesus Youth (theme under review)',
      event_date: '2026-12-29',
      start_time: 'TBD',
      location: LOCATION,
      rite: 'Roman',
      liturgical_day: 'Fifth Day within the Octave of Christmas',
      color: 'White',
      celebrant: 'To be confirmed: Bishop Dumas, Bishop Alex, or Fr. Bitaju',
      homilist: 'Fr. Thomas Pulickal',
      readings: '1 John 2:3-11 · Psalm 96:1-2a, 2b-3, 5b-6 · Luke 2:22-35 (Lectionary 202)',
      notes: 'Proper texts of the day unless otherwise approved.',
      slots: romanMinistries(true),
    },
    {
      slug: 'dec-30-mass',
      title: 'Roman Rite Mass',
      subtitle: null,
      event_date: '2026-12-30',
      start_time: 'TBD',
      location: LOCATION,
      rite: 'Roman',
      liturgical_day: 'Sixth Day within the Octave of Christmas',
      color: 'White',
      celebrant: 'Bishop Earl Fernandes',
      homilist: 'Bishop Earl Fernandes',
      readings: '1 John 2:12-17 · Psalm 96:7-8a, 8b-9, 10 · Luke 2:36-40 (Lectionary 203)',
      slots: romanMinistries(true),
    },
    {
      slug: 'dec-31-holy-qurbana',
      title: 'Syro-Malabar Holy Qurbana',
      subtitle: null,
      event_date: '2026-12-31',
      start_time: 'TBD',
      location: LOCATION,
      rite: 'Syro-Malabar',
      liturgical_day: 'Per the Syro-Malabar calendar',
      color: '',
      celebrant: 'Fr. Mathew Jacob',
      homilist: 'Fr. Stephen DeLacy (ADOP)',
      readings: 'To be provided by the Syro-Malabar clergy',
      notes: 'Rite-specific requirements coordinated with the Syro-Malabar clergy.',
      slots: qurbana,
    },
    {
      slug: 'jan-1-mary-mother-of-god',
      title: 'Solemnity of Mary, the Holy Mother of God',
      subtitle: null,
      event_date: '2027-01-01',
      start_time: 'TBD',
      location: LOCATION,
      rite: 'Roman',
      liturgical_day: 'Solemnity of Mary, the Holy Mother of God',
      color: 'White',
      celebrant: 'To be confirmed: Bishop Dumas or Bishop Alex',
      homilist: 'TBD',
      readings: 'Numbers 6:22-27 · Psalm 67:2-3, 5, 6, 8 · Galatians 4:4-7 · Luke 2:16-21 (Lectionary 18)',
      notes: 'Proper texts of the Solemnity. Gloria and Creed.',
      slots: romanMinistries(true),
    },
    adorationEvent('2026-12-30', 'dec-30-adoration', { notes: 'Adoration leads: Deacon Dony and Fr. Simon Lobo. Exposition: Fr. Terrance.' }),
    adorationEvent('2026-12-31', 'dec-31-adoration', { notes: 'Adoration leads: Jesus Youth of America leader (Sunil N. / Sindhu) and Raiju Varghese. Exposition: Fr. Rajeev or Fr. Kevin.' }),
    adorationEvent('2027-01-01', 'jan-1-adoration', { subtitle: 'With anointing prayer and call to action (details TBD)' }),
    {
      slug: 'jan-2-travelers-mass',
      title: 'Travelers Mass',
      subtitle: 'Sending forth in mission (theme under review)',
      event_date: '2027-01-02',
      start_time: 'TBD',
      location: LOCATION,
      rite: 'Roman',
      liturgical_day: 'Memorial of Saints Basil the Great and Gregory Nazianzen',
      color: 'White',
      celebrant: 'TBD',
      homilist: 'TBD',
      readings: '1 John 2:22-28 · Psalm 98:1, 2-3ab, 3cd-4 · John 1:19-28 (Lectionary 205), unless another formulary is approved',
      slots: romanMinistries(false),
    },
  ],
};
