import { assertNever, type DocBlock } from "../model";

export function ProposalBody({ block }: { block: DocBlock }) {
  switch (block.type) {
    case "heading":
    case "title":
    case "paragraph": return <p>{block.text}</p>;
    case "list": {
      const List = block.ordered ? "ol" : "ul";
      return <List>{block.items.map((text, i) => <li key={i}>{text}</li>)}</List>;
    }
    case "table": return <div className="proposal-table">
      <p>{block.caption}</p>
      <table><tbody>{block.rows.map((row, i) => <tr key={i}>{row.map((value, j) =>
        i ? <td key={j}>{value}</td> : <th key={j}>{value}</th>,
      )}</tr>)}</tbody></table>
    </div>;
    case "image": throw new Error("图片不能由助手生成或改写。");
    default: return assertNever(block);
  }
}
