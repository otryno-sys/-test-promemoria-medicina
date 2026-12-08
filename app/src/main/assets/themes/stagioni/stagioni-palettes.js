/**
 * Un Passo Alla Volta — Tema «Le Stagioni» (Fase 1B)
 * Definizione delle 16 combinazioni visive (4 stagioni × 4 fasi circadiane)
 * e interpolatore cromatico per la transizione stagionale di 30 giorni.
 *
 * Ogni combinazione garantisce contrasto WCAG AA >= 4.5:1 su superfici card
 * e preserva la piena leggibilità sulle 16 fotografie WebP senza alterarle.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.StagioniPalettes = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const VALID_SEASONS = ['spring', 'summer', 'autumn', 'winter'];
  const VALID_PHASES = ['dawn', 'day', 'dusk', 'night'];

  function clamp(v, min, max) {
    if (!Number.isFinite(v)) return min;
    return Math.min(max, Math.max(min, v));
  }

  function hexToRgb(hex) {
    const clean = String(hex || '#000000').replace('#', '').trim();
    if (clean.length === 3) {
      return [
        parseInt(clean[0] + clean[0], 16) || 0,
        parseInt(clean[1] + clean[1], 16) || 0,
        parseInt(clean[2] + clean[2], 16) || 0
      ];
    }
    return [
      parseInt(clean.slice(0, 2), 16) || 0,
      parseInt(clean.slice(2, 4), 16) || 0,
      parseInt(clean.slice(4, 6), 16) || 0
    ];
  }

  function rgbToHex(rgb) {
    const h = (n) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
    return '#' + h(rgb[0]) + h(rgb[1]) + h(rgb[2]);
  }

  function mixHex(hexA, hexB, t) {
    const u = clamp(t, 0, 1);
    const a = hexToRgb(hexA);
    const b = hexToRgb(hexB);
    return rgbToHex([
      a[0] + (b[0] - a[0]) * u,
      a[1] + (b[1] - a[1]) * u,
      a[2] + (b[2] - a[2]) * u
    ]);
  }

  function mixRgba(rgbaA, rgbaB, t) {
    const u = clamp(t, 0, 1);
    const r = Math.round(rgbaA[0] + (rgbaB[0] - rgbaA[0]) * u);
    const g = Math.round(rgbaA[1] + (rgbaB[1] - rgbaA[1]) * u);
    const b = Math.round(rgbaA[2] + (rgbaB[2] - rgbaA[2]) * u);
    const a = Number((rgbaA[3] + (rgbaB[3] - rgbaA[3]) * u).toFixed(3));
    return [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255), clamp(a, 0, 1)];
  }

  function rgbaToCss(rgba) {
    return 'rgba(' + rgba[0] + ', ' + rgba[1] + ', ' + rgba[2] + ', ' + rgba[3] + ')';
  }

  function relativeLuminance(rgb) {
    const conv = (v) => {
      const s = clamp(v, 0, 255) / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * conv(rgb[0]) + 0.7152 * conv(rgb[1]) + 0.0722 * conv(rgb[2]);
  }

  function contrastRatioHex(hex1, hex2) {
    const l1 = relativeLuminance(hexToRgb(hex1));
    const l2 = relativeLuminance(hexToRgb(hex2));
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  const PALETTES = {
    spring: {
      dawn: {
        isDarkUi: false,
        bg: '#EEF4EC',
        accent: '#3F7D4C',
        accentDark: '#265331',
        secondaryAccent: '#C96F82',
        text: '#1A281F',
        muted: '#415648',
        surfaceRgba: [250, 253, 248, 0.86],
        surfaceStrongRgba: [252, 254, 250, 0.93],
        borderRgba: [63, 125, 76, 0.24],
        navBgRgba: [248, 252, 246, 0.90],
        scrimTopRgba: [246, 238, 232, 0.14],
        scrimMidRgba: [242, 248, 240, 0.06],
        scrimBottomRgba: [22, 36, 26, 0.16]
      },
      day: {
        isDarkUi: false,
        bg: '#EAF3EC',
        accent: '#2F7245',
        accentDark: '#1E4E2E',
        secondaryAccent: '#D17A8C',
        text: '#15241A',
        muted: '#3A5142',
        surfaceRgba: [252, 255, 250, 0.89],
        surfaceStrongRgba: [253, 255, 252, 0.94],
        borderRgba: [47, 114, 69, 0.26],
        navBgRgba: [249, 253, 248, 0.92],
        scrimTopRgba: [232, 245, 236, 0.08],
        scrimMidRgba: [248, 252, 246, 0.14],
        scrimBottomRgba: [20, 34, 24, 0.14]
      },
      dusk: {
        isDarkUi: false,
        bg: '#F3EAE4',
        accent: '#9E563B',
        accentDark: '#6B3622',
        secondaryAccent: '#4E8255',
        text: '#281D18',
        muted: '#57433B',
        surfaceRgba: [252, 246, 241, 0.87],
        surfaceStrongRgba: [254, 249, 245, 0.93],
        borderRgba: [158, 86, 59, 0.26],
        navBgRgba: [250, 243, 237, 0.91],
        scrimTopRgba: [64, 48, 56, 0.10],
        scrimMidRgba: [248, 232, 220, 0.08],
        scrimBottomRgba: [28, 22, 18, 0.20]
      },
      night: {
        isDarkUi: true,
        bg: '#0E1914',
        accent: '#7CC48A',
        accentDark: '#A8E0B2',
        secondaryAccent: '#E09AAE',
        text: '#EEF6F0',
        muted: '#B5CABB',
        surfaceRgba: [16, 27, 22, 0.77],
        surfaceStrongRgba: [18, 31, 25, 0.86],
        borderRgba: [124, 196, 138, 0.26],
        navBgRgba: [14, 24, 19, 0.88],
        scrimTopRgba: [8, 16, 12, 0.0],
        scrimMidRgba: [10, 18, 14, 0.08],
        scrimBottomRgba: [8, 14, 10, 0.22]
      }
    },

    summer: {
      dawn: {
        isDarkUi: false,
        bg: '#F3F2E7',
        accent: '#286E50',
        accentDark: '#194B36',
        secondaryAccent: '#B97E22',
        text: '#1B271E',
        muted: '#465546',
        surfaceRgba: [253, 252, 245, 0.87],
        surfaceStrongRgba: [255, 254, 248, 0.93],
        borderRgba: [185, 126, 34, 0.26],
        navBgRgba: [251, 250, 242, 0.91],
        scrimTopRgba: [250, 242, 222, 0.12],
        scrimMidRgba: [250, 248, 236, 0.06],
        scrimBottomRgba: [22, 32, 20, 0.16]
      },
      day: {
        isDarkUi: false,
        bg: '#EEF4EA',
        accent: '#1C6543',
        accentDark: '#12442D',
        secondaryAccent: '#A66F17',
        text: '#14231A',
        muted: '#3A4F42',
        surfaceRgba: [255, 254, 248, 0.90],
        surfaceStrongRgba: [255, 255, 250, 0.95],
        borderRgba: [28, 101, 67, 0.26],
        navBgRgba: [252, 251, 244, 0.92],
        scrimTopRgba: [236, 244, 226, 0.06],
        scrimMidRgba: [254, 251, 240, 0.15],
        scrimBottomRgba: [18, 30, 18, 0.14]
      },
      dusk: {
        isDarkUi: false,
        bg: '#F4EAE0',
        accent: '#A85722',
        accentDark: '#733812',
        secondaryAccent: '#2C7250',
        text: '#291C12',
        muted: '#5B4432',
        surfaceRgba: [253, 245, 236, 0.88],
        surfaceStrongRgba: [255, 248, 240, 0.94],
        borderRgba: [168, 87, 34, 0.28],
        navBgRgba: [251, 242, 232, 0.91],
        scrimTopRgba: [66, 44, 34, 0.10],
        scrimMidRgba: [250, 230, 208, 0.08],
        scrimBottomRgba: [26, 18, 12, 0.20]
      },
      night: {
        isDarkUi: true,
        bg: '#0E1715',
        accent: '#E2B45A',
        accentDark: '#F2CF85',
        secondaryAccent: '#5EB88A',
        text: '#F4F3EC',
        muted: '#C0C6BA',
        surfaceRgba: [16, 24, 22, 0.77],
        surfaceStrongRgba: [18, 28, 25, 0.86],
        borderRgba: [226, 180, 90, 0.26],
        navBgRgba: [14, 22, 20, 0.88],
        scrimTopRgba: [8, 14, 12, 0.0],
        scrimMidRgba: [10, 16, 14, 0.08],
        scrimBottomRgba: [8, 12, 10, 0.22]
      }
    },

    autumn: {
      dawn: {
        isDarkUi: false,
        bg: '#F4EDE5',
        accent: '#96562A',
        accentDark: '#663818',
        secondaryAccent: '#B57B3A',
        text: '#291E16',
        muted: '#5A4738',
        surfaceRgba: [252, 248, 242, 0.87],
        surfaceStrongRgba: [254, 250, 245, 0.93],
        borderRgba: [150, 86, 42, 0.26],
        navBgRgba: [250, 245, 238, 0.91],
        scrimTopRgba: [242, 226, 210, 0.14],
        scrimMidRgba: [246, 234, 220, 0.07],
        scrimBottomRgba: [30, 22, 16, 0.18]
      },
      day: {
        isDarkUi: false,
        bg: '#F3ECE4',
        accent: '#8E4D22',
        accentDark: '#5F3214',
        secondaryAccent: '#7C6B36',
        text: '#251B13',
        muted: '#544335',
        surfaceRgba: [253, 249, 243, 0.90],
        surfaceStrongRgba: [255, 251, 246, 0.95],
        borderRgba: [142, 77, 34, 0.26],
        navBgRgba: [251, 246, 239, 0.92],
        scrimTopRgba: [238, 226, 212, 0.08],
        scrimMidRgba: [250, 242, 232, 0.15],
        scrimBottomRgba: [28, 20, 14, 0.16]
      },
      dusk: {
        isDarkUi: false,
        bg: '#F1E6DF',
        accent: '#994324',
        accentDark: '#682B15',
        secondaryAccent: '#B87236',
        text: '#281913',
        muted: '#5B4035',
        surfaceRgba: [250, 242, 236, 0.88],
        surfaceStrongRgba: [253, 246, 240, 0.94],
        borderRgba: [153, 67, 36, 0.28],
        navBgRgba: [248, 239, 232, 0.91],
        scrimTopRgba: [64, 38, 30, 0.10],
        scrimMidRgba: [244, 222, 206, 0.08],
        scrimBottomRgba: [28, 16, 12, 0.20]
      },
      night: {
        isDarkUi: true,
        bg: '#161210',
        accent: '#D89558',
        accentDark: '#EDB782',
        secondaryAccent: '#C97B4B',
        text: '#F5EFE8',
        muted: '#C8B8A9',
        surfaceRgba: [24, 19, 16, 0.79],
        surfaceStrongRgba: [28, 22, 19, 0.87],
        borderRgba: [216, 149, 88, 0.28],
        navBgRgba: [20, 16, 14, 0.89],
        scrimTopRgba: [14, 10, 8, 0.0],
        scrimMidRgba: [16, 12, 10, 0.08],
        scrimBottomRgba: [12, 9, 7, 0.22]
      }
    },

    winter: {
      dawn: {
        isDarkUi: false,
        bg: '#EBF0F5',
        accent: '#3F5F7D',
        accentDark: '#263E54',
        secondaryAccent: '#6C849C',
        text: '#18222C',
        muted: '#455565',
        surfaceRgba: [246, 249, 252, 0.87],
        surfaceStrongRgba: [249, 251, 254, 0.94],
        borderRgba: [63, 95, 125, 0.24],
        navBgRgba: [244, 248, 252, 0.91],
        scrimTopRgba: [226, 234, 242, 0.15],
        scrimMidRgba: [236, 242, 248, 0.07],
        scrimBottomRgba: [18, 26, 36, 0.18]
      },
      day: {
        isDarkUi: false,
        bg: '#EBF1F6',
        accent: '#315475',
        accentDark: '#1F3952',
        secondaryAccent: '#637C94',
        text: '#141F2A',
        muted: '#415364',
        surfaceRgba: [248, 251, 254, 0.90],
        surfaceStrongRgba: [251, 253, 255, 0.95],
        borderRgba: [49, 84, 117, 0.26],
        navBgRgba: [246, 250, 254, 0.92],
        scrimTopRgba: [224, 234, 244, 0.08],
        scrimMidRgba: [242, 247, 252, 0.15],
        scrimBottomRgba: [16, 24, 34, 0.16]
      },
      dusk: {
        isDarkUi: false,
        bg: '#ECEEF4',
        accent: '#4D5B7A',
        accentDark: '#303B54',
        secondaryAccent: '#77839E',
        text: '#1C202C',
        muted: '#4B5266',
        surfaceRgba: [245, 246, 250, 0.88],
        surfaceStrongRgba: [249, 250, 253, 0.94],
        borderRgba: [77, 91, 122, 0.26],
        navBgRgba: [243, 245, 250, 0.91],
        scrimTopRgba: [42, 48, 66, 0.12],
        scrimMidRgba: [228, 232, 242, 0.08],
        scrimBottomRgba: [18, 20, 30, 0.20]
      },
      night: {
        isDarkUi: true,
        bg: '#0C121B',
        accent: '#89AEE0',
        accentDark: '#B3CCF0',
        secondaryAccent: '#9BB0C9',
        text: '#ECF1F7',
        muted: '#B0BFCE',
        surfaceRgba: [14, 20, 29, 0.77],
        surfaceStrongRgba: [16, 23, 34, 0.86],
        borderRgba: [137, 174, 224, 0.26],
        navBgRgba: [12, 18, 26, 0.88],
        scrimTopRgba: [8, 12, 18, 0.0],
        scrimMidRgba: [10, 14, 22, 0.08],
        scrimBottomRgba: [8, 11, 18, 0.22]
      }
    }
  };

  function getBasePalette(season, phase) {
    const s = VALID_SEASONS.indexOf(season) !== -1 ? season : 'spring';
    const p = VALID_PHASES.indexOf(phase) !== -1 ? phase : 'day';
    return PALETTES[s][p];
  }

  function resolvePalette(phase, fromSeason, toSeason, weight) {
    const p = VALID_PHASES.indexOf(phase) !== -1 ? phase : 'day';
    const a = getBasePalette(fromSeason, p);
    const b = getBasePalette(toSeason || fromSeason, p);
    const w = clamp(Number(weight) || 0, 0, 1);

    const surfaceRgba = mixRgba(a.surfaceRgba, b.surfaceRgba, w);
    const surfaceStrongRgba = mixRgba(a.surfaceStrongRgba, b.surfaceStrongRgba, w);
    const borderRgba = mixRgba(a.borderRgba, b.borderRgba, w);
    const navBgRgba = mixRgba(a.navBgRgba, b.navBgRgba, w);
    const scrimTopRgba = mixRgba(a.scrimTopRgba, b.scrimTopRgba, w);
    const scrimMidRgba = mixRgba(a.scrimMidRgba, b.scrimMidRgba, w);
    const scrimBottomRgba = mixRgba(a.scrimBottomRgba, b.scrimBottomRgba, w);

    const bg = mixHex(a.bg, b.bg, w);
    const accent = mixHex(a.accent, b.accent, w);
    const accentDark = mixHex(a.accentDark, b.accentDark, w);
    const secondaryAccent = mixHex(a.secondaryAccent, b.secondaryAccent, w);
    const text = mixHex(a.text, b.text, w);
    const muted = mixHex(a.muted, b.muted, w);
    const cardSolidHex = rgbToHex([surfaceRgba[0], surfaceRgba[1], surfaceRgba[2]]);

    return {
      phase: p,
      fromSeason: VALID_SEASONS.indexOf(fromSeason) !== -1 ? fromSeason : 'spring',
      toSeason: VALID_SEASONS.indexOf(toSeason) !== -1 ? toSeason : (VALID_SEASONS.indexOf(fromSeason) !== -1 ? fromSeason : 'spring'),
      weight: w,
      isDarkUi: p === 'night',
      bg: bg,
      accent: accent,
      accentDark: accentDark,
      secondaryAccent: secondaryAccent,
      text: text,
      muted: muted,
      cardSolidHex: cardSolidHex,
      surfaceCss: rgbaToCss(surfaceRgba),
      surfaceStrongCss: rgbaToCss(surfaceStrongRgba),
      borderCss: rgbaToCss(borderRgba),
      navBgCss: rgbaToCss(navBgRgba),
      scrimTopCss: rgbaToCss(scrimTopRgba),
      scrimMidCss: rgbaToCss(scrimMidRgba),
      scrimBottomCss: rgbaToCss(scrimBottomRgba)
    };
  }

  return {
    VALID_SEASONS: VALID_SEASONS.slice(),
    VALID_PHASES: VALID_PHASES.slice(),
    PALETTES: PALETTES,
    getBasePalette: getBasePalette,
    resolvePalette: resolvePalette,
    contrastRatioHex: contrastRatioHex,
    hexToRgb: hexToRgb,
    mixHex: mixHex
  };
});
