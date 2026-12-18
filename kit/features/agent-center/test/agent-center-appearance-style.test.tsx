import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AgentCenter } from '../src/components/AgentCenter.js';
import { sessionFor } from './session-fixture.js';

describe('AgentCenter committed appearance surface', () => {
  it('keeps an unavailable saved voice visible without silently replacing it', async () => {
    const session = await sessionFor({
      appearance: {
        status: 'ready', presentationRevision: 'p-voice',
        defaultVoiceReference: 'preset_voice_id:Vivian',
        voiceCatalog: { state: 'ready', sourceLabel:'Preset', message:null, sources:{preset:{state:'ready',reason:null,message:null,truncated:false},custom:{state:'ready',reason:null,message:null,truncated:false}}, truncated: false, options: [{
          reference: 'preset_voice_id:default', name: 'Default', kind: 'preset_voice_id', supportedLangs:[],
        }] },
      },
    });
    const markup = renderToStaticMarkup(<AgentCenter activeSection="appearance" session={session} />);
    expect(markup).toContain('The saved voice is not listed in the current voice catalog.');
    expect(markup).toContain('preset_voice_id:Vivian');
    expect(session.getSnapshot().state.appearance.defaultVoiceReference).toBe('preset_voice_id:Vivian');
  });

  it('shows the saved body and motion without inventing a running display', async () => {
    const session = await sessionFor({
      appearance: {
        status: 'ready', presentationRevision: '12', workRevision: '5', contentFormat: 'vrm',
        avatarAssetRef: 'avatar:committed', avatarAssetValid: true,
        motionAssetRef: 'vrma_listening',
      },
    });
    const markup = renderToStaticMarkup(<AgentCenter activeSection="appearance" session={session} />);
    expect(markup).toContain('data-agent-center-appearance-surface="saved-work"');
    expect(markup).toContain('VRM + VRMA');
    expect(markup).toContain('vrma_listening');
    expect(markup).toContain('avatar:committed');
  });

  it('does not fabricate a preview for a canonical backend without an embedded renderer', async () => {
    const session = await sessionFor({
      appearance: {
        status: 'ready', presentationRevision: 'p3', contentFormat: 'image',
        avatarAssetRef: 'avatar:opaque', avatarAssetValid: true,
      },
    });
    const markup = renderToStaticMarkup(<AgentCenter activeSection="appearance" session={session} />);
    expect(markup).toContain('View this work in a compatible desktop app.');
    expect(markup).not.toContain('<img');
    expect(markup).toMatch(/disabled=""/u);
  });

  it('keeps the previous committed appearance recoverable when the current renderer is unavailable', async () => {
    const appearance = {
      status: 'invalid' as const,
      presentationRevision: 'p4',
      contentFormat: 'live2d' as const,
      avatarAssetRef: 'avatar:current',
      avatarAssetValid: true,
      previousSelection: {
        contentFormat: 'vrm' as const,
        avatarAssetReference: 'avatar:previous',
      },
    };
    const session = await sessionFor({ appearance });
    const markup = renderToStaticMarkup(<AgentCenter activeSection="appearance" session={session} />);
    expect(markup).toContain('Restore previous appearance');
  });

  it('renders the Runtime-bound default voice and avatar autoplay state', async () => {
    const session = await sessionFor({
      appearance: {
        status: 'not_configured',
        presentationRevision: 'p4',
        defaultVoiceReference: 'voice_asset_id:voice-song-lian',
        avatarAutoplay: true,
      },
    });
    const markup = renderToStaticMarkup(<AgentCenter activeSection="appearance" session={session} />);
    expect(markup).toContain('data-agent-center-default-voice="bound"');
    expect(markup).toContain('data-agent-center-default-voice-reference="voice_asset_id:voice-song-lian"');
    expect(markup).toContain('data-agent-center-avatar-autoplay="enabled"');
    expect(markup).toContain('role="switch"');
    expect(markup).toContain('aria-checked="true"');
  });
});
