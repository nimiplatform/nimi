export type PreviewProps = { t: (en: string, zh: string) => string };

export function Brand({ icon, name }: { icon: string; name: string }) {
  return <strong className="kp-brand"><img src={`/demo/${icon}-icon.png`} alt="" />{name}</strong>;
}
