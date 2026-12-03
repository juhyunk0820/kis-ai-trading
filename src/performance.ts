export type DayValue={day:string;valueKrw:number|null};
export function portfolioHistory(values:DayValue[],flows:Map<string,number>,fixture:boolean){
  let factor:number|null=1;
  return values.map((row,i)=>{
    const previous=i>0?values[i-1]:undefined;
    if(row.valueKrw===null||previous?.valueKrw===null)factor=null;
    if(previous&&factor!==null){
      const cash=fixture?0:flows.get(row.day);
      // The owner confirms net external cash since the preceding valuation, at end of period.
      if(cash===undefined||!previous.valueKrw||row.valueKrw===null)factor=null;
      else factor*= (row.valueKrw-cash)/previous.valueKrw;
    }
    return factor===null?null:(factor-1)*100;
  });
}
