import type { NimiAIConfigCloudConnectorOption, NimiCloudModelTarget } from '@nimiplatform/sdk/ai';
import type { NimiShellCopy } from '../core/i18n.js';

export function createCloudModelActions(
  doc: Document,
  copy: NimiShellCopy,
  connections: readonly NimiAIConfigCloudConnectorOption[],
  currentRef: string | undefined,
  refresh: (connectorRef: string) => Promise<void>,
  save: (connectorRef: string, target: NimiCloudModelTarget) => Promise<boolean>,
): HTMLFieldSetElement {
  const controls = doc.createElement('fieldset');
  controls.className = 'cloud-actions';
  controls.setAttribute('aria-label', copy.cloudConnection);
  const actions = doc.createElement('div');
  actions.className = 'cloud-actions-row';

  const notice = doc.createElement('div');
  notice.className = 'cloud-feedback';
  function clearNotice() {
    notice.removeAttribute('role');
    notice.textContent = '';
  }

  function showActions(connection: NimiAIConfigCloudConnectorOption | undefined) {
    actions.replaceChildren();
    clearNotice();
    controls.querySelector('form')?.remove();
    if (!connection) return;

    if (connection.supportsLiveDiscovery) {
      const button = doc.createElement('button');
      button.className = 'btn btn-secondary btn-xs';
      button.type = 'button';
      button.dataset.shellAction = 'refresh-cloud-models';
      button.textContent = copy.refreshCloudModels;
      button.addEventListener('click', async () => {
        controls.setAttribute('aria-busy', 'true');
        controls.disabled = true;
        button.textContent = copy.refreshingCloudModels;
        clearNotice();
        try {
          await refresh(connection.connectorRef);
          notice.setAttribute('role', 'status');
          notice.textContent = copy.cloudModelsRefreshed;
        } catch {
          notice.setAttribute('role', 'alert');
          notice.textContent = copy.cloudRefreshFailed;
        } finally {
          controls.removeAttribute('aria-busy');
          controls.disabled = false;
          button.textContent = copy.refreshCloudModels;
        }
      });
      actions.append(button);
    }

    const toggle = doc.createElement('button');
    toggle.className = 'btn btn-secondary btn-xs';
    toggle.type = 'button';
    toggle.dataset.shellAction = 'enter-model-id';
    toggle.textContent = copy.enterModelId;
    toggle.setAttribute('aria-expanded', 'false');
    actions.append(toggle);

    const form = doc.createElement('form');
    form.hidden = true;
    const model = doc.createElement('input');
    model.className = 'model-id-input';
    model.setAttribute('aria-label', copy.modelId);
    model.placeholder = copy.modelId;
    model.autocomplete = 'off';
    model.spellcheck = false;
    model.required = true;
    model.maxLength = 256;
    form.append(model);

    const protocol = doc.createElement('select');
    const dialects = connection.selectableDialects ?? [];
    if (dialects.length > 1) {
      const advanced = doc.createElement('details');
      const summary = doc.createElement('summary');
      summary.textContent = copy.modelProtocol;
      protocol.className = 'cloud-select';
      protocol.setAttribute('aria-label', copy.modelProtocol);
      for (const dialect of ['', ...dialects]) {
        const option = doc.createElement('option');
        option.value = dialect;
        option.textContent = dialect || copy.autoProtocol;
        protocol.append(option);
      }
      advanced.append(summary, protocol);
      form.append(advanced);
    }
    const submit = doc.createElement('button');
    submit.type = 'submit';
    submit.className = 'btn btn-primary btn-sm';
    submit.textContent = copy.saveModel;
    submit.disabled = true;
    model.addEventListener('input', () => { submit.disabled = !model.value.trim(); });
    form.append(submit);
    controls.append(form);

    const setOpen = (open: boolean) => {
      form.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.textContent = open ? copy.cancel : copy.enterModelId;
      if (open) model.focus();
      else toggle.focus();
    };
    toggle.addEventListener('click', () => {
      clearNotice();
      setOpen(form.hidden === true);
    });
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const modelId = model.value.trim();
      if (!modelId || controls.disabled) return;
      clearNotice();
      const saved = await save(connection.connectorRef, {
        provider: connection.provider, modelId, wireDialect: protocol.value, targetSource: 'direct',
      });
      if (saved) {
        setOpen(false);
        form.reset();
        submit.disabled = true;
        notice.setAttribute('role', 'status');
        notice.textContent = copy.modelSaved;
      }
    });
  }

  if (connections.length > 1) {
    const selector = doc.createElement('select');
    selector.className = 'cloud-select';
    selector.setAttribute('aria-label', copy.cloudConnection);
    const placeholder = doc.createElement('option');
    placeholder.value = '';
    placeholder.textContent = copy.chooseCloudConnection;
    selector.append(placeholder);
    for (const connection of connections) {
      const option = doc.createElement('option');
      option.value = connection.connectorRef;
      option.textContent = connection.label || connection.provider;
      option.selected = connection.connectorRef === currentRef;
      selector.append(option);
    }
    const select = () => showActions(connections.find((item) => item.connectorRef === selector.value));
    selector.addEventListener('change', select);
    controls.append(selector, actions, notice);
    select();
  } else {
    const label = doc.createElement('span');
    label.className = 'cloud-name';
    label.textContent = connections[0]!.label || connections[0]!.provider;
    controls.append(actions, notice);
    showActions(connections[0]);
    actions.prepend(label);
  }
  return controls;
}
