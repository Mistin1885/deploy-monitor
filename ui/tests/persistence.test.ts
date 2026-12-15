import {test} from 'node:test'
import assert from 'node:assert/strict'
import {detect,assess} from '../src/resources/stack/persistence.ts'
test('mount variables, read only, tmpfs and missing deployment evidence',()=>{
 const source=detect(['services:\n  web:\n    volumes: ["config:/config:ro", "/app/cache", {type: tmpfs, target: /tmp}]\n  db:\n    volumes: ["${PGDATA:-/data/pg}:/var/lib/postgresql"]'])
 assert.equal(source.mounts.length,2)
 assert.equal(source.mounts[1].host_env,'PGDATA')
 assert.equal(source.mounts[0].readonly,true)
 const live={missing:false,pending:false,mounts:[{service:'db',running:true,readonly:false,kind:'bind',target:'/var/lib/postgresql'}]}
 assert.match(assess(live,source),/web/)
 assert.match(assess({...live,missing:true},source),/missing/)
 assert.match(assess({...live,pending:true},source),/pending/)
 assert.match(assess(undefined,source),/could not be verified/)
 assert.match(assess({...live,mounts:[]},detect(['services: {app: {image: web}}'])),/No writable/)
})
