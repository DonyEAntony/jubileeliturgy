// Masses for Various Needs and Occasions and Votive Masses (Roman Missal, 3rd ed.)
// with their Lectionary for Mass (Vol. IV) numbers. Used for the per-Mass formulary choice.
const PROPER = 'Proper of the day';

const FORMULARIES = [
  { group: 'For Holy Church', items: [
    ['For the Church', '827–831'],
    ['For a Council or a Synod / For a Spiritual or Pastoral Gathering', '838–842'],
    ['For Priests', '843–847'],
    ['For Ministers of the Church', '848–851'],
    ['For Vocations to Holy Orders or Religious Life', '857–861'],
    ['For the Laity', '862–866'],
    ['For the Unity of Christians', '867–871'],
    ['For the Evangelization of Peoples', '872–876'],
    ['For Persecuted Christians', '877–881'],
  ] },
  { group: 'For Civil Needs', items: [
    ['For the Country or a City / For the Progress of Peoples', '882–886'],
    ['For Peace and Justice', '887–891'],
    ['For Reconciliation', '892–896'],
    ['For the Beginning of the Civil Year', '902–906'],
    ['For Refugees and Exiles', '927–931'],
    ['For the Sick', '933–937'],
  ] },
  { group: 'For Various Intentions', items: [
    ['In Thanksgiving to God (For Giving Thanks to God)', '943–947'],
    ['For the Remission of Sins', '948–952'],
    ['For Promoting Charity', '953–956'],
    ['For Promoting Harmony (To Foster Harmony)', '953–956'],
    ['For Family and Friends', '953–956'],
    ['For the Family', '957'],
  ] },
  { group: 'Votive Masses', items: [
    ['The Most Holy Trinity', '968'],
    ['The Most Holy Eucharist', '976–981'],
    ['Jesus Christ, the Eternal High Priest', '982'],
    ['The Most Holy Name of Jesus', '983–988'],
    ['The Most Sacred Heart of Jesus', '995–1000'],
    ['The Holy Spirit', '1001'],
    ['The Blessed Virgin Mary', '1002'],
    ['The Blessed Virgin Mary, Mother of the Church', ''],
    ['Saint Joseph', '1004'],
    ['All the Saints', '1010'],
  ] },
];

const STATUSES = ['Proposed', "Needs bishop's permission", 'Approved', 'Not permitted'];

const lookup = new Map();
for (const g of FORMULARIES) for (const [title, lect] of g.items) lookup.set(title, { title, lect, group: g.group });

const info = title => lookup.get(title) || (title && title !== PROPER ? { title, lect: '', group: 'Other' } : null);

// Rough guidance on whether a Mass for Various Needs or a Votive Mass may replace the
// Mass of the day, by date (GIRM 374–376). Covers the Christmas season dates this site uses.
function guidance(ev) {
  if (!ev || ev.rite !== 'Roman') return null;
  const day = (ev.liturgical_day || '').toLowerCase();
  const md = (ev.event_date || '').slice(5);
  if (day.includes('solemnity') || ['12-25', '01-01'].includes(md))
    return { level: 'no', text: 'Solemnity: a Mass for Various Needs or a Votive Mass may not replace the Mass of the day (GIRM 374).' };
  if (md >= '12-26' && md <= '12-31')
    return { level: 'bishop', text: "Within the Octave of Christmas: only for a graver need or pastoral advantage, by direction or permission of the diocesan bishop (GIRM 374). Ridgecrest is in the Diocese of Charlotte." };
  if (day.includes('sunday'))
    return { level: 'bishop', text: 'Sunday: check GIRM 374 and the table of liturgical days before choosing another formulary.' };
  if (md >= '01-02' && md <= '01-12' || day.includes('memorial'))
    return { level: 'celebrant', text: 'Christmas weekday or obligatory memorial: allowed for a real need or pastoral advantage, at the judgment of the rector or the priest celebrant (GIRM 376).' };
  return { level: 'celebrant', text: 'Check the liturgical day against GIRM 373–376.' };
}

// The display line for a celebration: null when it uses the proper of the day.
function describe(ev) {
  if (!ev || !ev.formulary || ev.formulary === PROPER) return null;
  const i = info(ev.formulary);
  const kind = i.group === 'Votive Masses' ? 'Votive Mass' : i.group === 'Other' ? '' : 'Mass for Various Needs and Occasions';
  return { title: i.title, kind, lect: i.lect, status: ev.formulary_status || 'Proposed', note: ev.formulary_note || '' };
}

module.exports = { PROPER, FORMULARIES, STATUSES, info, guidance, describe };
