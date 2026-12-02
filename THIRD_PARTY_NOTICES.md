# Third-Party Notices & Astronomical Data Sources

This file documents the external scientific references, public-domain data sources, and licensing status of astronomical components included in **Un Passo Alla Volta** (experimental branch `feature/tema-faro`, Phase 3A).

---

## 1. Planetary Orbital Elements (Offline — 5 Naked-Eye Planets)

- **Component:** `app/src/main/assets/themes/faro/faro-astronomy.js` (`getPlanetPositions`)
- **Primary Source:** NASA / Jet Propulsion Laboratory (Caltech) — Solar System Dynamics (SSD), *"Approximate Positions of the Planets"* (E. M. Standish & J. G. Williams, 1992; post-2006 IAU version using `JD_TDB`, URS Clearance `CL#21-4165`).
- **Source URL:** https://ssd.jpl.nasa.gov/planets/approx_pos.html
- **Tables Used & Validity Intervals:**
  - **Table 1:** Keplerian elements and rates (mean ecliptic and equinox of J2000), valid for **`1800 AD – 2050 AD`**.
  - **Table 2a & Table 2b:** Extended Keplerian elements with `b, c, s, f` terms for Jupiter and Saturn, valid for **`3000 BC – 3000 AD`**.
- **License / Terms of Use:** Public Domain (verified on https://ssd.jpl.nasa.gov/faq.html: *"No permissions are needed. The data provided on this site are considered public domain. However, use of information from this site does not imply NASA/Caltech/JPL endorsement."*).
- **Attribution:**
  > NASA/JPL Solar System Dynamics. Data retrieved on 2026-12-02. "Approximate Positions of the Planets" (E. M. Standish & J. G. Williams, 1992). https://ssd.jpl.nasa.gov/planets/approx_pos.html. Implemented 100% offline in JavaScript with local J2000-to-date precession and topocentric horizontal conversion. Use does not imply NASA/Caltech/JPL endorsement.

---

## 2. Solar, Lunar, Sidereal, Precession, Refraction & Galactic Plane Formulas

- **Component:** `app/src/main/assets/themes/faro/faro-astronomy.js`
- **References:**
  - NOAA Solar Calculation equations (U.S. Government / Public Domain).
  - Jean Meeus, *Astronomical Algorithms* (2nd ed., Willmann-Bell) — standard analytical mathematical formulas for GMST/LST (Ch. 12), IAU 1976 / Lieske precession (Ch. 21), lunar position, parallax & phase (Ch. 40, 47, 48), and planetary visual magnitude (Ch. 41).
  - G. G. Bennett (1982) / Sæmundsson (1986) atmospheric refraction formula.
  - Fred Espenak & Jean Meeus, NASA Five Millennium Canon polynomial approximation for $\Delta T$.
  - Standard IAU 1958 Galactic coordinate system constants rotated to J2000.0 ($\alpha_G = 192.85948^\circ$, $\delta_G = +27.12825^\circ$, $l_{\text{NCP}} = 122.93192^\circ$) for procedural Milky Way plane generation.
- **License / Status:** Pure original JavaScript implementation of standard scientific mathematical formulas and physical constants. No third-party source code or external textures are copied.

---

## 3. External Star Catalogs Status (Phase 3A)

- **Status:** **NONE INCLUDED.**
- No third-party real star catalog (including Yale Bright Star Catalogue `V/50`, ESA Hipparcos/Tycho-2/Gaia, HYG Database, `d3-celestial/data`, or Stellarium datasets) is bundled or redistributed in this build.
- Only the schema specification (`SKY_CATALOG_SCHEMA_VERSION = "1.0.0"`), strict validator (`validateExternalStarCatalog`), and empty importer contract (`createCatalogImporter`) are provided for a future explicitly authorized catalog (priority: written commercial authorization from ESA via `data.licences@esa.int`).
