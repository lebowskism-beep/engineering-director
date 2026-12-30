/**
 * Initial museum spatial graph scaffold.
 * Nodes and links are planned wayfinding anchors, not a validated walkable mesh.
 * Route planning filters inaccessible links and closed destinations.
 */
export type MuseumRouteNode={id:string;label:string;kind:"atrium"|"wing"|"gallery";destinationId?:string;status:"planned"|"open"};
export type MuseumRouteEdge={from:string;to:string;distance:number;accessible:boolean;status:"planned"|"open"};
export const museumRouteNodes:MuseumRouteNode[]=[
{id:"atrium",label:"Central Atrium",kind:"atrium",status:"open"},
{id:"aviation-wing",label:"Aviation & Space",kind:"wing",destinationId:"aviation-aerobatics",status:"planned"},
{id:"arts-wing",label:"Arts & Design",kind:"wing",destinationId:"faberge-eggs",status:"planned"},
{id:"history-wing",label:"Human History & Archaeology",kind:"wing",destinationId:"egyptology",status:"planned"},
{id:"natural-history-wing",label:"Natural History",kind:"wing",destinationId:"natural-history",status:"planned"},
{id:"gems-wing",label:"Gems & Minerals",kind:"wing",destinationId:"gems-minerals",status:"planned"}
];
export const museumRouteEdges:MuseumRouteEdge[]=[
{from:"atrium",to:"aviation-wing",distance:28,accessible:true,status:"planned"},
{from:"atrium",to:"arts-wing",distance:25,accessible:true,status:"planned"},
{from:"atrium",to:"history-wing",distance:30,accessible:true,status:"planned"},
{from:"atrium",to:"natural-history-wing",distance:18,accessible:true,status:"planned"},
{from:"atrium",to:"gems-wing",distance:26,accessible:true,status:"planned"}
];
export function planMuseumRoute(from:string,to:string,accessibleOnly=true){
 if(from===to)return [from];
 const queue:[string,number,string[]][]=[[from,0,[from]]],best=new Map<string,number>([[from,0]]);
 while(queue.length){queue.sort((a,b)=>a[1]-b[1]);const [node,cost,path]=queue.shift()!;if(node===to)return path;
  for(const edge of museumRouteEdges){if(edge.status!=="open"&&edge.status!=="planned")continue;if(accessibleOnly&&!edge.accessible)continue;
   const next=edge.from===node?edge.to:edge.to===node?edge.from:null;if(!next)continue;const n=cost+edge.distance;if(n<(best.get(next)??Infinity)){best.set(next,n);queue.push([next,n,[...path,next]]);}
  }
 }
 return null;
}
