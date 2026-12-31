import { showSettingsTab } from '../../src/globals';

const SUMMAR_ID = 'summar';

/**
 * Mirrors the Obsidian settings window: open() renders the last used tab
 * synchronously, into a document that may belong to a separate window.
 */
function createHarness(options: { separateWindow: boolean; lastTabId: string; alreadyOpen?: boolean }) {
  const settingsDocument = options.separateWindow
    ? document.implementation.createHTMLDocument('Settings')
    : document;
  const renderedTabs: string[] = [];
  const summarSettingTab = {
    id: SUMMAR_ID,
    savedTabId: 'common-tab',
    activateTab: jest.fn((tabId: string) => { renderedTabs.push(tabId); }),
  };
  const setting = {
    isOpen: false,
    activeTab: null as { id: string } | null,
    open: jest.fn(() => {
      if (setting.isOpen) return;
      setting.isOpen = true;
      const modal = settingsDocument.createElement('div');
      modal.className = 'modal mod-settings';
      const nav = settingsDocument.createElement('div');
      nav.className = 'vertical-tab-nav-item';
      nav.innerText = 'Summar';
      nav.addEventListener('click', () => show(SUMMAR_ID));
      modal.append(nav);
      settingsDocument.body.append(modal);
      show(options.lastTabId);
    }),
    openTabById: jest.fn((id: string) => show(id)),
  };
  function show(id: string) {
    setting.activeTab = id === SUMMAR_ID ? summarSettingTab : { id };
    if (id === SUMMAR_ID) renderedTabs.push(summarSettingTab.savedTabId);
  }
  if (options.alreadyOpen) setting.open();
  const plugin = {
    manifest: { id: SUMMAR_ID },
    summarSettingTab,
    app: { setting, commands: { executeCommandById: () => setting.open() } },
  };
  return { plugin: plugin as any, setting, renderedTabs, summarSettingTab };
}

describe('showSettingsTab', () => {
  let frameRequests: jest.SpyInstance;

  beforeEach(() => {
    document.body.innerHTML = '';
    frameRequests = jest.spyOn(globalThis, 'requestAnimationFrame').mockReturnValue(1);
  });

  afterEach(() => frameRequests.mockRestore());

  test.each([
    ['the main window', false],
    ['a separate window', true],
  ])('selects the requested Summar tab when settings open in %s', (_name, separateWindow) => {
    const { plugin, setting, renderedTabs } = createHarness({ separateWindow, lastTabId: 'appearance' });

    showSettingsTab(plugin, 'schedule-tab');

    expect(setting.activeTab?.id).toBe(SUMMAR_ID);
    expect(renderedTabs).toEqual(['schedule-tab']);
    expect(frameRequests).not.toHaveBeenCalled();
  });

  test('switches the inner tab without rendering again when Summar settings are already open', () => {
    const { plugin, setting, summarSettingTab } = createHarness({
      separateWindow: true, lastTabId: SUMMAR_ID, alreadyOpen: true,
    });

    showSettingsTab(plugin, 'schedule-tab');

    expect(summarSettingTab.activateTab).toHaveBeenCalledWith('schedule-tab');
    expect(setting.openTabById).not.toHaveBeenCalled();
  });
});
