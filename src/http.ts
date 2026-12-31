import crypto from 'node:crypto';
import express from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { authplaneMcpAuth } from '@authplane/mcp';
import { createMcpServer } from './server.js';

const host=process.env.MCP_HOST||'127.0.0.1';
const port=Number(process.env.MCP_PORT||'8100');
const issuer=process.env.AUTHPLANE_ISSUER;
const resource=process.env.AUTHPLANE_RESOURCE;
const mode=process.env.BT_MODE||'readonly';
if(!issuer||!resource) throw new Error('AUTHPLANE_ISSUER and AUTHPLANE_RESOURCE are required');
if(!['readonly','full'].includes(mode)) throw new Error('BT_MODE must be readonly or full');

async function createAuthWithRetry(){
  let last:unknown;
  for(let attempt=1;attempt<=30;attempt++){
    try{
      return await authplaneMcpAuth({
        issuer, resource,
        scopes:mode==='full'?['tools/manage','tools/readonly']:['tools/readonly'],
      });
    }catch(error){
      last=error;
      process.stderr.write(`AuthPlane discovery attempt ${attempt}/30 failed: ${error instanceof Error?error.message:String(error)}\n`);
      await new Promise(resolve=>setTimeout(resolve,1000));
    }
  }
  throw new Error(`AuthPlane discovery failed after 30 attempts: ${String(last)}`);
}
const auth=await createAuthWithRetry();
const app=express();
app.use(express.json({limit:'2mb'}));
app.get(auth.protectedResourceMetadataPath,auth.protectedResourceMetadataHandler);
const sessions=new Map<string,{transport:StreamableHTTPServerTransport;server:McpServer}>();

app.all('/mcp',auth.bearerAuth,async(req,res)=>{
  try{
    const sessionId=req.headers['mcp-session-id'] as string|undefined;
    let entry=sessionId?sessions.get(sessionId):undefined;
    if(!entry){
      const newId=crypto.randomUUID();
      const transport=new StreamableHTTPServerTransport({sessionIdGenerator:()=>newId});
      const server=createMcpServer(mode);
      await server.connect(transport);
      entry={transport,server};
      sessions.set(newId,entry);
      transport.onclose=()=>sessions.delete(newId);
    }
    await entry.transport.handleRequest(req,res,req.body);
  }catch(error){
    process.stderr.write(`MCP request failed: ${error instanceof Error?error.stack:String(error)}\n`);
    if(!res.headersSent) res.status(500).json({error:'internal_error'});
  }
});
app.listen(port,host,()=>process.stderr.write(`Baota MCP listening on http://${host}:${port}/mcp mode=${mode}\n`));
process.on('SIGTERM',()=>process.exit(0));
process.on('SIGINT',()=>process.exit(0));
