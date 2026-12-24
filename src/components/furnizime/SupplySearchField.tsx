'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RiBox3Line } from 'react-icons/ri'
import BarcodeField, { type BarcodeFieldHandle } from '@/components/pos/BarcodeField'
import { lookupBarcode, useCatalog, type CatalogProduct } from '@/lib/catalog'
import { findProducts, searchIndex } from '@/lib/product-search'

const NO_PRODUCTS: CatalogProduct[] = []

/** Loads the shared catalogue while mounted and hands it up. Renders nothing. */
function CatalogFeed({ onProducts }: { onProducts: (products: CatalogProduct[]) => void }) {
  const { products } = useCatalog()
  useEffect(() => onProducts(products), [products, onProducts])
  return null
}

/**
 * "Kërko produkt ose barkod" on Furnizimet: suggestions while typing, and a
 * scan + Enter picks the product directly. The catalogue is only loaded once
 * the field is used, so opening the page costs nothing extra.
 */
export default function SupplySearchField({ onSelect }: { onSelect: (p: CatalogProduct) => void }) {
  const [active, setActive] = useState(false)
  const [products, setProducts] = useState<CatalogProduct[]>(NO_PRODUCTS)
  const [query, setQuery] = useState('')
  const fieldRef = useRef<BarcodeFieldHandle>(null)

  const select = useCallback(
    (p: CatalogProduct) => {
      fieldRef.current?.clear()
      setQuery('')
      onSelect(p)
    },
    [onSelect]
  )

  const findByBarcode = useCallback(
    (code: string) => products.find((p) => p.barcodes.some((b) => b.trim() === code.trim())),
    [products]
  )

  const onScan = useCallback(
    (code: string) => {
      const found = findByBarcode(code)
      if (found) {
        select(found)
        return
      }
      fieldRef.current?.notice('Duke kërkuar...')
      lookupBarcode(code).then(
        (p) => {
          if (p) {
            fieldRef.current?.flash('success', p.emri, 900)
            select(p)
          } else fieldRef.current?.flash('error', 'Produkti nuk u gjet', 1500)
        },
        () => fieldRef.current?.flash('error', 'Gabim gjatë kërkimit të barkodit', 1500)
      )
    },
    [findByBarcode, select]
  )

  const index = useMemo(() => searchIndex(products), [products])
  const results = useMemo(() => findProducts(index, query, 8), [index, query])

  return (
    <div className="mb-4" onFocus={() => setActive(true)}>
      {active && <CatalogFeed onProducts={setProducts} />}
      <BarcodeField
        ref={fieldRef}
        products={products}
        findByBarcode={findByBarcode}
        onScan={onScan}
        onPick={select}
        onQuery={setQuery}
        autoFocus={false}
        placeholder="Kërko produkt ose barkod"
      />
      {results.length > 0 && (
        <ul className="card mt-2 divide-y divide-slate-100 max-h-72 overflow-y-auto">
          {results.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                onClick={() => select(p)}
                className="w-full flex items-center gap-3 px-3 py-2.5 text-left hover:bg-blue-50 active:bg-blue-100"
              >
                <RiBox3Line className="text-blue-500 flex-shrink-0" />
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-medium text-slate-800 truncate">{p.emri}</span>
                  <span className="block text-xs text-slate-400 truncate">
                    {p.njesia}
                    {p.furnitorEmri && ` · ${p.furnitorEmri}`}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {query.trim() !== '' && products.length > 0 && results.length === 0 && (
        <p className="mt-2 text-sm text-slate-400">Asnjë produkt nuk përputhet me kërkimin</p>
      )}
    </div>
  )
}
