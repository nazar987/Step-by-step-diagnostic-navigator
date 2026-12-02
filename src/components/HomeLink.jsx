import { LayoutGrid } from 'lucide-react';

export default function HomeLink() {
  return (
    <a className="button secondary small-button" href="#/" aria-label="Главное меню" title="Главное меню">
      <LayoutGrid aria-hidden="true" size={17} />
      <span>Главное меню</span>
    </a>
  );
}
