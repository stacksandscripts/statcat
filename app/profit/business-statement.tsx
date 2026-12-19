import type { BusinessProfit, StatementRow } from '@/lib/reporting/profit-business';
import { businessStatement } from '@/lib/reporting/profit-business';

const ROW_CLASS: Record<StatementRow['kind'], string | undefined> = {
  line: undefined,
  total: 'pl-total',
  result: 'pl-result',
  net: 'pl-result pl-net',
};

/**
 * The statement with a column for each shop and one for the business
 * (lib/reporting/profit-business.ts). It scrolls sideways inside its panel
 * when the shops do not fit, with the line names held in place.
 */
export function BusinessStatement({
  business,
  money,
  caption,
}: {
  business: BusinessProfit;
  money: (cents: number) => string;
  caption: string;
}) {
  const rows = businessStatement(business);
  const columns = business.shops.length + 2;

  return (
    <div className="table-scroll">
      <table className="pl-statement pl-business">
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            <th scope="col">
              <span className="visually-hidden">Line</span>
            </th>
            {business.shops.map((shop) => (
              <th key={shop.shopId} scope="col">
                {shop.shopName}
              </th>
            ))}
            <th scope="col">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.flatMap((row, index) => {
            // Gross and net profit are their own results, not sections.
            const heading =
              row.section !== rows[index - 1]?.section &&
              row.kind !== 'result' &&
              row.kind !== 'net' ? (
                <tr key={`section-${row.section}`} className="pl-section">
                  <th scope="rowgroup" colSpan={columns}>
                    {row.section}
                  </th>
                </tr>
              ) : null;
            return [
              heading,
              <tr key={`${row.section}-${row.label}`} className={ROW_CLASS[row.kind]}>
                <th scope="row">{row.label}</th>
                {row.cells.map((cents, cell) => (
                  <td key={business.shops[cell]!.shopId}>{money(cents)}</td>
                ))}
                <td className="pl-business-total">{money(row.total)}</td>
              </tr>,
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}
