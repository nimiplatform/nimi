import type { NimiAIConfigCloudConnectorOption, NimiCloudModelTarget } from '@nimiplatform/sdk/ai';
import type { NimiShellCopy } from '../core/i18n.js';
import { centerIcon } from './center-icons.js';

export function createCloudModelActions(
  doc: Document,
  copy: NimiShellCopy,
  connections: readonly NimiAIConfigCloudConnectorOption[],
  currentRef: string | undefined,
  refresh: (connectorRef: string) => Promise<void>,
  save: (connectorRef: string, target: NimiCloudModelTarget) => Promise<boolean>,
): HTMLElement {
  const controls = doc.createElement('div');
  controls.className = 'cloud-actions';
  const actions = doc.createElement('div');
  actions.className = 'cloud-actions-row';
  const notice = doc.createElement('div');
  notice.className = 'cloud-feedback';
  const choices = doc.createElement('div');
  choices.className = 'refresh-choices';
  choices.hidden = true;
  const form = doc.createElement('form');
  form.hidden = true;
  controls.append(actions, choices, form, notice);

  function iconButton(action: string, icon: 'refresh' | 'plus', text: string) {
    const button = doc.createElement('button');
    button.type = 'button';
    button.dataset.shellAction = action;
    button.setAttribute('aria-label', text);
    button.title = connections.length === 1 ? text + ' · ' + connections[0]!.label : text;
    button.append(centerIcon(doc, icon));
    actions.append(button);
    return button;
  }

  const live = connections.filter(connection => connection.supportsLiveDiscovery);
  const refreshButton = live.length ? iconButton('refresh-cloud-models', 'refresh', copy.refreshCloudModels) : null;
  const add = iconButton('enter-model-id', 'plus', copy.enterModelId);
  const multiple = connections.length > 1;
  const connector = doc.createElement('select');
  connector.className = 'cloud-select';
  connector.setAttribute('aria-label', copy.cloudConnection);
  const model = doc.createElement('input');
  model.className = 'model-id-input';
  model.setAttribute('aria-label', copy.modelId);
  model.placeholder = copy.modelId;
  model.autocomplete = 'off';
  model.spellcheck = false;
  model.required = true;
  model.maxLength = 256;
  const advanced = doc.createElement('details');
  const summary = doc.createElement('summary');
  summary.textContent = copy.modelProtocol;
  const protocol = doc.createElement('select');
  protocol.className = 'cloud-select';
  protocol.setAttribute('aria-label', copy.modelProtocol);
  advanced.append(summary, protocol);
  const submit = doc.createElement('button');
  submit.type = 'submit';
  submit.className = 'btn btn-primary btn-sm';
  submit.textContent = copy.saveModel;
  const name = doc.createElement('label');
  name.className = 'cloud-name';
  if (multiple) {
    name.append(copy.cloudConnection, connector);
    connector.required = true;
    connector.append(new Option(copy.chooseCloudConnection, ''));
    for (const connection of connections) {
      connector.append(new Option(connection.label || connection.provider, connection.connectorRef));
    }
  } else {
    name.textContent = connections[0]!.label || connections[0]!.provider;
  }
  form.append(name, model, submit);
  const selected = () => multiple ? connections.find(item => item.connectorRef === connector.value) : connections[0];
  const validate = () => { submit.disabled = !selected() || !model.value.trim(); };
  const updateProtocol = () => {
    const dialects = selected()?.selectableDialects ?? [];
    protocol.replaceChildren();
    if (dialects.length > 1) {
      protocol.append(new Option(copy.autoProtocol, ''), ...dialects.map(dialect => new Option(dialect, dialect)));
      submit.before(advanced);
    } else advanced.remove();
    validate();
  };
  connector.value = currentRef ?? '';
  connector.addEventListener('change', updateProtocol);
  model.addEventListener('input', validate);
  updateProtocol();

  function expand(panel: HTMLElement | null) {
    choices.hidden = panel !== choices;
    form.hidden = panel !== form;
    if (multiple) refreshButton?.setAttribute('aria-expanded', String(!choices.hidden));
    add.setAttribute('aria-expanded', String(!form.hidden));
    notice.removeAttribute('role');
    notice.textContent = '';
  }
  expand(null);

  async function refreshOne(connection: NimiAIConfigCloudConnectorOption) {
    expand(null);
    notice.setAttribute('role', 'status');
    notice.textContent = copy.refreshingCloudModels;
    try {
      await refresh(connection.connectorRef);
      notice.textContent = copy.cloudModelsRefreshed;
    } catch {
      notice.setAttribute('role', 'alert');
      notice.textContent = copy.cloudRefreshFailed;
    }
    refreshButton?.focus({ preventScroll: true });
  }

  if (refreshButton && multiple) {
    const caption = doc.createElement('span');
    caption.textContent = copy.refreshCloudModels;
    choices.append(caption);
    for (const connection of live) {
      const option = doc.createElement('button');
      option.type = 'button';
      option.className = 'btn btn-secondary btn-sm';
      option.textContent = connection.label || connection.provider;
      option.addEventListener('click', () => { void refreshOne(connection); });
      choices.append(option);
    }
    refreshButton.addEventListener('click', () => expand(choices.hidden ? choices : null));
  } else if (refreshButton) {
    refreshButton.addEventListener('click', () => { void refreshOne(live[0]!); });
  }

  add.addEventListener('click', () => {
    expand(form.hidden ? form : null);
    if (!form.hidden) (selected() ? model : connector).focus();
  });
  controls.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing || (choices.hidden && form.hidden)) return;
    event.preventDefault();
    (form.hidden ? refreshButton : add)?.focus();
    expand(null);
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const connection = selected();
    const modelId = model.value.trim();
    if (!connection || !modelId || submit.matches(':disabled')) return;
    notice.textContent = '';
    const saved = await save(connection.connectorRef, {
      provider: connection.provider, modelId, wireDialect: protocol.value, targetSource: 'direct',
    });
    if (saved) {
      model.value = '';
      advanced.open = false;
      updateProtocol();
      expand(null);
      add.focus({ preventScroll: true });
      notice.setAttribute('role', 'status');
      notice.textContent = copy.modelSaved;
    }
  });
  return controls;
}
