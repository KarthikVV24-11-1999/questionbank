import { describe, expect, it } from 'vitest';
import { describeEquation } from './index.js';

const said = (source: string): string => describeEquation({ kind: 'math', source });

describe('units, read aloud', () => {
  it.each([
    ['u = 20\\ \\mathrm{m/s}', 'u equals 20 metres per second'],
    ['g = 10\\ \\mathrm{m/s^2}', 'g equals 10 metres per second squared'],
    ['10\\,\\mathrm{m\\,s^{-1}}', '10 metres per second'],
    ['v = 1\\ \\mathrm{m/s}', 'v equals 1 metre per second'],
    ['5\\ \\mathrm{kg}', '5 kilograms'],
    ['3\\ \\mathrm{N\\,m}', '3 newton metres'],
    ['1000\\ \\mathrm{kg/m^3}', '1000 kilograms per metre cubed'],
    ['4\\ \\mathrm{J/(mol)}', null],
    ['8.3\\ \\mathrm{J\\,mol^{-1}\\,K^{-1}}', '8.3 joules per mole kelvin'],
    ['6\\ \\Omega', '6 omega'],
    ['6\\ \\mathrm{\\Omega}', '6 ohms'],
    ['2\\ \\mathrm{kW}', '2 kilowatts'],
    ['9\\ \\mathrm{V} + 2\\ \\mathrm{A}', '9 volts plus 2 amperes'],
    ['12\\ \\mathrm{mol}', '12 moles'],
  ] as const)('%s', (source, words) => {
    if (words === null) return expect(said(source)).not.toContain('per');
    expect(said(source)).toBe(words);
  });

  it('leaves an upright letter that is not a unit, or has no number before it, as it was', () => {
    expect(said('\\mathrm{A} + 1')).toBe('A plus 1');
    expect(said('\\int x\\,\\mathrm{d}x')).not.toContain('metre');
    expect(said('2\\ \\mathrm{xyz}')).toBe('2 xyz');
  });
});
