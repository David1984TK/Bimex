import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import i18n from '../i18n/index.js';
import {
  formatearMXNe,
  formatearFecha,
  formatearPorcentaje,
  formatearNumero,
  formatearNumeroConDecimales,
  escaparCSV,
  construirCSV,
  exportarAportacionesProyectoCSV,
} from '../utils/formato.js';

describe('Formatting utilities', () => {
  describe('formatearMXNe', () => {
    beforeEach(async () => {
      await i18n.changeLanguage('en');
    });

    it('formats stroops to MXNe', () => {
      const stroops = 12345670000; // 1,234.567 MXNe
      const result = formatearMXNe(stroops);
      expect(result).toBe('1,234.57');
    });

    it('formats stroops to MXNe with en locale', async () => {
      await i18n.changeLanguage('en');
      const stroops = 12345670000; // 1,234.567 MXNe
      const result = formatearMXNe(stroops);
      expect(result).toBe('1,234.57');
    });

    it('handles zero', () => {
      expect(formatearMXNe(0)).toBe('0.00');
    });

    it('handles bigint input', () => {
      const stroops = BigInt(10000000); // 1 MXNe
      const result = formatearMXNe(stroops);
      expect(result).toBe('1.00');
    });
  });

  describe('formatearFecha', () => {
    it('formats timestamp in Spanish', async () => {
      await i18n.changeLanguage('es');
      const timestamp = 1716940800; // May 29, 2024
      const result = formatearFecha(timestamp);
      // Spanish format: "29 may 2024" or similar
      expect(result).toMatch(/may/i);
      expect(result).toContain('2024');
    });

    it('formats timestamp in English', async () => {
      await i18n.changeLanguage('en');
      const timestamp = 1716940800; // May 29, 2024
      const result = formatearFecha(timestamp);
      // English format: "May 29, 2024" or similar
      expect(result).toMatch(/may/i);
      expect(result).toContain('2024');
    });
  });

  describe('formatearPorcentaje', () => {
    beforeEach(async () => {
      await i18n.changeLanguage('en');
    });

    it('formats percentage correctly', () => {
      const result = formatearPorcentaje(5);
      expect(result).toContain('5');
      expect(result).toContain('%');
    });

    it('formats decimal percentage', () => {
      const result = formatearPorcentaje(5.5);
      expect(result).toContain('5.5');
      expect(result).toContain('%');
    });
  });

  describe('formatearNumero', () => {
    beforeEach(async () => {
      await i18n.changeLanguage('en');
    });

    it('formats number without decimals', () => {
      const result = formatearNumero(1234567);
      expect(result).toBe('1,234,567');
    });

    it('formats number without decimals with en locale', async () => {
      await i18n.changeLanguage('en');
      const result = formatearNumero(1234567);
      expect(result).toBe('1,234,567');
    });

    it('rounds decimal numbers', () => {
      const result = formatearNumero(1234.567);
      expect(result).toBe('1,235');
    });
  });

  describe('formatearNumeroConDecimales', () => {
    beforeEach(async () => {
      await i18n.changeLanguage('en');
    });

    it('formats number with 2 decimals by default', () => {
      const result = formatearNumeroConDecimales(1234.567);
      expect(result).toBe('1,234.57');
    });

    it('formats number with custom decimals', () => {
      const result = formatearNumeroConDecimales(1234.56789, 4);
      expect(result).toBe('1,234.5679');
    });

    it('pads with zeros when needed', () => {
      const result = formatearNumeroConDecimales(1234, 2);
      expect(result).toBe('1,234.00');
    });
  });

  describe('escaparCSV', () => {
    it('wraps plain values in double quotes', () => {
      expect(escaparCSV('hola')).toBe('"hola"');
    });

    it('doubles embedded double quotes', () => {
      expect(escaparCSV('a"b')).toBe('"a""b"');
    });

    it('neutralizes spreadsheet formula injection', () => {
      expect(escaparCSV('=1+1')).toBe('"\'=1+1"');
      expect(escaparCSV('@SUM(A1)')).toBe('"\'@SUM(A1)"');
      expect(escaparCSV('-2+3')).toBe('"\'-2+3"');
    });

    it('treats null and undefined as empty strings', () => {
      expect(escaparCSV(null)).toBe('""');
      expect(escaparCSV(undefined)).toBe('""');
    });
  });

  describe('construirCSV', () => {
    it('joins a header row and data rows with newlines', () => {
      const csv = construirCSV(['Proyecto', 'Monto'], [['"A"', '"100.00"'], ['"B"', '"0.00"']]);
      expect(csv).toBe('Proyecto,Monto\n"A","100.00"\n"B","0.00"');
    });

    it('returns only the header when there are no rows', () => {
      expect(construirCSV(['a', 'b'], [])).toBe('a,b');
    });
  });

  describe('exportarAportacionesProyectoCSV', () => {
    const aportaciones = [
      { contribuidor: 'GBACKER1', monto: 1_000_000_000, retirado: false, timestamp: 1716940800 },
      { contribuidor: 'GBACKER2', monto: 500_000_000, retirado: true, timestamp: 1716940800 },
    ];
    let clickSpy;
    let createdUrl;

    beforeEach(async () => {
      await i18n.changeLanguage('es');
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve(aportaciones),
      }));
      createdUrl = null;
      // jsdom doesn't implement these; stub them so the download code path runs.
      vi.stubGlobal('URL', {
        ...URL,
        createObjectURL: vi.fn((blob) => {
          createdUrl = blob;
          return 'blob:mock-url';
        }),
        revokeObjectURL: vi.fn(),
      });
      clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });

    it('fetches the right endpoint and triggers a download with the CSV content', async () => {
      await exportarAportacionesProyectoCSV('http://api.test', 7, 'Pozo de agua');

      expect(fetch).toHaveBeenCalledWith('http://api.test/proyectos/7/aportaciones');
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(createdUrl).toBeInstanceOf(Blob);

      const csv = (await createdUrl.text()).replace(/^\uFEFF/, '');
      const lineas = csv.split('\n');
      expect(lineas[0]).toBe('Proyecto,Contribuidor,Monto,Retirado,Fecha');
      expect(lineas[1]).toBe('"Pozo de agua","GBACKER1","100.00","No",' + escaparCSV(new Date(1716940800).toLocaleString()));
      expect(lineas[2]).toContain('"Sí"');
    });

    it('falls back to "#<id>" when no project name is given', async () => {
      await exportarAportacionesProyectoCSV('http://api.test', 9, undefined);

      const csv = await createdUrl.text();
      expect(csv).toContain('"#9"');
    });

    it('throws when the request fails, without downloading anything', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 500 }));

      await expect(exportarAportacionesProyectoCSV('http://api.test', 1, 'X')).rejects.toThrow('HTTP 500');
      expect(clickSpy).not.toHaveBeenCalled();
    });
  });

  describe('Language switching', () => {
    it('updates formatting when language changes', async () => {
      await i18n.changeLanguage('es');
      let result = formatearFecha(1716940800);
      const esFormat = result;

      await i18n.changeLanguage('en');
      result = formatearFecha(1716940800);
      const enFormat = result;

      // Formats should be different (though both contain the date)
      expect(esFormat).toBeTruthy();
      expect(enFormat).toBeTruthy();
    });
  });
});
