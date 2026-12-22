import packageJson from '../../../package.json';
import { APP_VERSION } from './version';

describe('APP_VERSION', () => {
  it('matches package.json', () => {
    expect(APP_VERSION).toBe(packageJson.version);
  });
});
