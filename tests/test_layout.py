import unittest
from html.parser import HTMLParser
from pathlib import Path

class Layout(HTMLParser):
 def __init__(self):super().__init__();self.stack=[];self.parents={};self.ids=[]
 def handle_starttag(self,tag,attrs):
  attrs=dict(attrs);identity=attrs.get('id');self.ids.extend([identity] if identity else [])
  if identity:self.parents[identity]=[i for _,i in self.stack if i]
  if tag not in {'meta','link','input','br','hr','img','source','use'}:self.stack.append((tag,identity))
 def handle_endtag(self,tag):
  for i in range(len(self.stack)-1,-1,-1):
   if self.stack[i][0]==tag:self.stack=self.stack[:i];break

class LayoutTests(unittest.TestCase):
 def test_workspaces_preserve_unique_ids_and_section_boundaries(self):
  layout=Layout();layout.feed((Path(__file__).resolve().parents[1]/'index.html').read_text(encoding='utf-8'))
  self.assertEqual(len(layout.ids),len(set(layout.ids)))
  self.assertIn('releases-view',layout.parents['release-cards'])
  for identity in ('request-overview','request-filter-form','diagnostic-detail','route-diagnostics'):self.assertIn('live-view',layout.parents[identity])
  for identity in ('evaluation-conclusion','evaluation-workbench','quality-content'):self.assertIn('quality-view',layout.parents[identity])
