// The Hippo Code app icon asset shown on auth and pairing prompts.
import appIconUrl from "../../../../hippo/brand/assets/apple-touch-icon.png";

export function T3AppIcon(props: { readonly className?: string }) {
  return <img src={appIconUrl} alt="" className={props.className} />;
}
