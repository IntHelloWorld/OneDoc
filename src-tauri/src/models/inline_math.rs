use serde::{Deserialize, Serialize};

/// A marker on a text run. The editable expression is stored only in TextRun::text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MathKind {
    Omml,
}

#[derive(Debug, PartialEq)]
pub enum MathNode {
    Literal(char),
    Group(Vec<MathNode>),
    Fraction {
        numerator: Vec<MathNode>,
        denominator: Vec<MathNode>,
    },
    Radical {
        degree: Option<Vec<MathNode>>,
        body: Vec<MathNode>,
    },
    Script {
        base: Box<MathNode>,
        sub: Option<Vec<MathNode>>,
        sup: Option<Vec<MathNode>>,
    },
}

const MAX_BYTES: usize = 4096;
const MAX_ATOMS: usize = 512;
const MAX_DEPTH: usize = 16;

/// Parse the portable inline syntax at the trust boundary, before rendering.
pub fn parse_inline_math(text: &str) -> Result<Vec<MathNode>, String> {
    if text.len() > MAX_BYTES {
        return Err("公式超过 4096 字节".into());
    }
    if text
        .chars()
        .any(|c| c.is_control() || matches!(c, '\u{fffe}' | '\u{ffff}'))
    {
        return Err("公式中包含无效字符".into());
    }
    let mut parser = Parser {
        rest: text,
        atoms: 0,
    };
    let nodes = parser.sequence(0)?;
    if !parser.rest.is_empty() {
        return Err("公式中有多余的右花括号".into());
    }
    Ok(nodes)
}

struct Parser<'a> {
    rest: &'a str,
    atoms: usize,
}

impl Parser<'_> {
    fn count(&mut self) -> Result<(), String> {
        self.atoms += 1;
        if self.atoms > MAX_ATOMS {
            return Err("公式超过 512 个元素".into());
        }
        Ok(())
    }

    fn eat(&mut self, token: &str) -> bool {
        if let Some(rest) = self.rest.strip_prefix(token) {
            self.rest = rest;
            true
        } else {
            false
        }
    }

    fn argument(&mut self, depth: usize) -> Result<Vec<MathNode>, String> {
        if !self.eat("{") {
            return Err("公式参数需用花括号包围".into());
        }
        let body = self.sequence(depth + 1)?;
        if !self.eat("}") {
            return Err("公式缺少右花括号".into());
        }
        Ok(body)
    }

    fn atom(&mut self, c: char, depth: usize) -> Result<MathNode, String> {
        self.count()?;
        if c == '{' {
            return self.argument(depth).map(MathNode::Group);
        }
        self.rest = &self.rest[c.len_utf8()..];
        match c {
            '_' | '^' => Err("上下标必须紧跟公式元素".into()),
            '\\' if self.eat("frac") => Ok(MathNode::Fraction {
                numerator: self.argument(depth)?,
                denominator: self.argument(depth)?,
            }),
            '\\' if self.eat("sqrt") => Ok(MathNode::Radical {
                degree: None,
                body: self.argument(depth)?,
            }),
            '\\' if self.eat("root") => Ok(MathNode::Radical {
                degree: Some(self.argument(depth)?),
                body: self.argument(depth)?,
            }),
            '\\' => match self.rest.chars().next() {
                Some(s @ ('\\' | '{' | '}' | '_' | '^')) => {
                    self.rest = &self.rest[1..];
                    Ok(MathNode::Literal(s))
                }
                _ => Err("不支持的公式命令".into()),
            },
            c => Ok(MathNode::Literal(c)),
        }
    }

    fn sequence(&mut self, depth: usize) -> Result<Vec<MathNode>, String> {
        if depth > MAX_DEPTH {
            return Err("公式嵌套超过 16 层".into());
        }
        let mut nodes = Vec::new();
        let mut non_space = false;
        while let Some(c) = self.rest.chars().next() {
            if c == '}' {
                break;
            }
            let base = self.atom(c, depth)?;
            let mut sub = None;
            let mut sup = None;
            while let Some(op @ ('_' | '^')) = self.rest.chars().next() {
                self.count()?;
                let slot = if op == '_' { &mut sub } else { &mut sup };
                if slot.is_some() {
                    return Err("同一元素的上标或下标重复".into());
                }
                self.rest = &self.rest[1..];
                *slot = Some(self.argument(depth)?);
            }
            if sub.is_some() || sup.is_some() {
                non_space = true;
                nodes.push(MathNode::Script {
                    base: Box::new(base),
                    sub,
                    sup,
                });
            } else {
                non_space |= c != ' ';
                nodes.push(base);
            }
        }
        if !non_space {
            return Err("公式或参数不能为空".into());
        }
        Ok(nodes)
    }
}

#[cfg(test)]
mod tests;
