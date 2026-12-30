/** Graphics options. Everything that noticeably costs performance can be switched off. */
export interface GraphicsSettings {
  shadows: boolean;
  effects: boolean;
  coverage: boolean;
  glow: boolean;
  buildingDetails: boolean;
  streetLife: boolean;
  trees: boolean;
  streetLights: boolean;
  clouds: boolean;
  raindrops: boolean;
  sharp: boolean;
  minimap: boolean;
}

export type SettingName = keyof GraphicsSettings;

const KEY = 'shield-city-graphics';

export const FULL_GRAPHICS: Readonly<GraphicsSettings> = {
  shadows: true,
  effects: true,
  coverage: true,
  glow: true,
  buildingDetails: true,
  streetLife: true,
  trees: true,
  streetLights: true,
  clouds: true,
  raindrops: true,
  sharp: true,
  minimap: true,
};

export const LIGHT_GRAPHICS: Readonly<GraphicsSettings> = {
  shadows: false,
  effects: false,
  coverage: false,
  glow: false,
  buildingDetails: false,
  streetLife: false,
  trees: false,
  streetLights: true,
  clouds: false,
  raindrops: false,
  sharp: false,
  // It costs next to nothing and shows what is going on.
  minimap: true,
};

export class Settings {
  readonly graphics: GraphicsSettings = { ...FULL_GRAPHICS };
  private readonly listeners: (() => void)[] = [];

  constructor() {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      for (const name of Object.keys(FULL_GRAPHICS) as SettingName[]) {
        const value = (saved as Partial<Record<SettingName, unknown>>)?.[name];
        if (typeof value === 'boolean') this.graphics[name] = value;
      }
    } catch {
      // Storage may be blocked or damaged; the defaults are fine.
    }
  }

  change(values: Partial<GraphicsSettings>): void {
    Object.assign(this.graphics, values);
    try {
      localStorage.setItem(KEY, JSON.stringify(this.graphics));
    } catch {
      // The choice then lasts until the page is closed.
    }
    for (const listener of this.listeners) listener();
  }

  onChange(listener: () => void): void {
    this.listeners.push(listener);
  }
}
