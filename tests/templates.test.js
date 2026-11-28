'use strict';

process.env.API_KEY = process.env.API_KEY || 'a'.repeat(32);

const {
  renderTemplate,
  formatObjectsList,
  appendFooter,
} = require('../src/utils/templates');

describe('templates', () => {
  it('renders variables', () => {
    expect(renderTemplate('Hi {{name}}', { name: 'Ali' })).toBe('Hi Ali');
  });

  it('formats object lists', () => {
    expect(formatObjectsList(['A'])).toBe('A');
    expect(formatObjectsList(['A', 'B'])).toBe('A and B');
    expect(formatObjectsList(['A', 'B', 'C'])).toBe('A, B, and C');
  });

  it('appends footer once', () => {
    const t = appendFooter('Hello');
    expect(t).toContain('STOP');
    expect(appendFooter(t).split('STOP').length).toBe(t.split('STOP').length);
  });
});
