export type MuseumDestination={id:string;title:string;wing:string;aliases:string[];status:"planned"|"open";waypoint:{target:[number,number,number];yaw:number;pitch:number;distance:number}};
export const museumDestinations:MuseumDestination[]=[
{id:"aviation-aerobatics",title:"Aerobatics & Precision Flight",wing:"Aviation & Space",aliases:["aerobatics","aerobatic flying","air show","airshow","stunt flying","stunt planes","precision flying","aviation aerobatics"],status:"planned",waypoint:{target:[-7,3,-8],yaw:-.55,pitch:-.12,distance:17}},
{id:"faberge-eggs",title:"The Fabergé Eggs",wing:"Arts & Design",aliases:["faberge","faberge egg","faberge eggs","fabergé","fabergé egg","fabergé eggs","imperial eggs","imperial russian eggs"],status:"planned",waypoint:{target:[8,2,-8],yaw:.6,pitch:-.1,distance:16}},
{id:"egyptology",title:"Ancient Egypt & Egyptology",wing:"Human History & Archaeology",aliases:["egyptology","ancient egypt","egypt","egyptian gallery","egyptian artifacts","pharaohs","mummies","pyramids","king tut","tutankhamun"],status:"planned",waypoint:{target:[8,2,8],yaw:2.4,pitch:-.12,distance:17}},
{id:"natural-history",title:"Natural History",wing:"Natural History",aliases:["natural history","dinosaurs","fossils","prehistoric life"],status:"planned",waypoint:{target:[0,2,0],yaw:0,pitch:-.12,distance:19}},
{id:"gems-minerals",title:"Gems, Minerals & Crystals",wing:"Gems & Minerals",aliases:["gems","gemstones","minerals","crystals","geodes","amethyst"],status:"planned",waypoint:{target:[10,2,1],yaw:1.2,pitch:-.1,distance:16}}
];
export const normalizeMuseumQuery=(s:string)=>s.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim().replace(/\s+/g," ");
const tokens=(s:string)=>normalizeMuseumQuery(s).split(" ").filter(Boolean);
type Match={destination:MuseumDestination;score:number;matchedAlias:string};
export type MuseumDestinationResolution={status:"matched"|"ambiguous"|"not-found";destination?:MuseumDestination;matches:MuseumDestination[]};
function scoreAlias(query:string,alias:string):number{
 if(query===alias)return 1000+alias.length;
 if(query.includes(alias))return 800+alias.length;
 if(alias.includes(query)&&query.length>=5)return 500+query.length;
 const qt=tokens(query),at=tokens(alias);if(!qt.length||!at.length)return 0;
 const overlap=qt.filter(t=>at.includes(t)).length;
 const coverage=overlap/Math.max(qt.length,at.length);
 if(coverage>=.66&&overlap>=2)return 300+Math.round(coverage*100)+overlap;
 return 0;
}
export function resolveMuseumDestinationDetailed(query:string):MuseumDestinationResolution{
 const q=normalizeMuseumQuery(query);if(!q)return {status:"not-found",matches:[]};
 const byId=new Map<string,Match>();
 for(const destination of museumDestinations)for(const raw of [destination.title,...destination.aliases]){
  const alias=normalizeMuseumQuery(raw),score=scoreAlias(q,alias);if(score>(byId.get(destination.id)?.score??0))byId.set(destination.id,{destination,score,matchedAlias:alias});
 }
 const ranked=[...byId.values()].filter(x=>x.score>0).sort((a,b)=>b.score-a.score);
 if(!ranked.length)return {status:"not-found",matches:[]};
 const top=ranked.filter(x=>x.score===ranked[0].score);
 if(top.length>1)return {status:"ambiguous",matches:top.map(x=>x.destination)};
 return {status:"matched",destination:ranked[0].destination,matches:[ranked[0].destination]};
}
export function resolveMuseumDestination(query:string){const result=resolveMuseumDestinationDetailed(query);return result.status==="matched"?result.destination??null:null;}
