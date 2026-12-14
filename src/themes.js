// Themes are plain sets of CSS variables, so adding one is just adding an object.
// Keys: bg page, pn panels, ch chrome, bd borders, tx text, mu muted, ac accent,
// sel selection, cur current line; h heading, k keyword, s string, c comment,
// n number, v variable, f function.
export const themes = {
  dark: {
    label: 'Dark',
    bg: '#1b1d23', pn: '#16181d', ch: '#22252c', bd: '#2d313a', tx: '#d7dae0', mu: '#8b93a1',
    ac: '#6cb6ff', sel: '#2a3446', cur: '#21242b',
    h: '#6cb6ff', k: '#c792ea', s: '#a5d6a7', c: '#7f8794', n: '#f2a65a', v: '#f07178', f: '#82aaff'
  },
  light: {
    label: 'Light',
    bg: '#ffffff', pn: '#f5f6f8', ch: '#eceef2', bd: '#d9dce2', tx: '#1f2328', mu: '#5b6472',
    ac: '#0b62c4', sel: '#dbe8fb', cur: '#f3f6fb',
    h: '#0b62c4', k: '#7c3aed', s: '#1a7f37', c: '#6a737d', n: '#b35900', v: '#b42318', f: '#0b62c4'
  },
  forest: {
    label: 'Forest (dark)',
    bg: '#1d211e', pn: '#171a18', ch: '#232824', bd: '#323a34', tx: '#dbe2dc', mu: '#8e9a91',
    ac: '#8fd19e', sel: '#2c3a30', cur: '#222824',
    h: '#8fd19e', k: '#e0a8d8', s: '#d8c58a', c: '#7c877f', n: '#f2a65a', v: '#f0918b', f: '#9fc4f0'
  }
};

export function applyTheme(id) {
  const t = themes[id] || themes.dark;
  const root = document.documentElement.style;
  for (const [k, v] of Object.entries(t)) if (k !== 'label') root.setProperty('--' + k, v);
  document.documentElement.dataset.theme = id;
  document.documentElement.style.colorScheme = id === 'light' ? 'light' : 'dark';
}
