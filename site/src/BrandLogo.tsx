export function BrandLogo() {
  return (
    <picture>
      <source media="(max-width: 630px)" srcSet="/memeify-cat.webp" width={48} height={48} />
      <img className="brand-logo" src="/memeify-logo.webp" width={156} height={52} alt="" />
    </picture>
  );
}
